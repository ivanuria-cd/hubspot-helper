/**
 * Servicio de gestión de objetos custom (SPEC-0007). Orquesta el store local de
 * definiciones, el conector de schemas de HubSpot, la reconciliación y la aplicación
 * de cambios. Nunca aplica cambios en HubSpot sin confirmación explícita y entorno.
 * Estado y cambios pendientes POR ENTORNO (§34): `syncHubspot` reconcilia ambos entornos
 * y `applyChange` decide create/update según el estado del entorno DESTINO.
 * Ref API: /crm-object-schemas/2026-03/schemas (SPEC-0007 §2, migrado a 2026-03 en §33).
 */
import {
  emptyEnvironments,
  type CustomObjectDefinition,
  type CustomObjectsSyncResult,
  type EnvSchemaState,
  type ObjectApplyChangeInput,
  type ObjectChangeResult,
  type ObjectDeleteDraftInput,
  type ObjectDiscardChangeInput,
  type ObjectGetSchemaInput,
  type ObjectsListSchemasInput,
  type ObjectUpsertDraftInput,
} from '@shared/types/custom-objects';
import { CUSTOM_OBJECT_ENVIRONMENTS } from '@shared/types/custom-objects';
import type { HubSpotEnvironment } from '@shared/types/hubspot';
import type { RemoteSchema, SchemasApi } from '../connectors/hubspot/schemas';
import { STANDARD_OBJECTS } from '../connectors/hubspot/objects';
import { hubspotErrorMessage as sharedHubspotErrorMessage } from '../connectors/hubspot/errors';
import type { CustomObjectStore } from './store';
import type { CustomObjectsDriveState } from './drive-state';
import { buildArchiveChange, cleanOptions, createSchemaBody, updateSchemaBody } from './changes';
import { reconcileEnvironment, summarize } from './reconcile';
import { migrateDefinitions } from './migrate';
import { createDriveMetaOps } from '../shared/drive-meta-ops';

export interface CustomObjectServiceDeps {
  store: CustomObjectStore;
  schemasApiFor: (projectId: string) => SchemasApi;
  activeEnvironment: (projectId: string) => HubSpotEnvironment;
  newId: () => string;
  now: () => string;
}

// Versión compartida en el conector (SPEC-0003 §19): añade el mapeo 401/403/429/409/400.
function hubspotErrorMessage(error: unknown): string {
  return sharedHubspotErrorMessage(error, 'El objeto');
}

/** Detecta el error de HubSpot «el objeto ya existe» para reconciliar y actualizar (patrón SPEC-0006 §38). */
function isAlreadyExists(error: unknown): boolean {
  const e = error as {
    response?: { status?: number; data?: { category?: string; message?: string } };
    message?: string;
  };
  const status = e?.response?.status;
  const category = e?.response?.data?.category;
  const message = e?.response?.data?.message ?? e?.message ?? '';
  return status === 409 || category === 'OBJECT_ALREADY_EXISTS' || /already exists/i.test(message);
}

function sanitizeDefinition(
  def: ObjectUpsertDraftInput['definition'],
): ObjectUpsertDraftInput['definition'] {
  return {
    ...def,
    properties: def.properties.map((p) => ({ ...p, options: cleanOptions(p.options) })),
  };
}

export function createCustomObjectService(deps: CustomObjectServiceDeps) {
  const isoNow = deps.now ?? (() => new Date().toISOString());

  function changeFactory() {
    return { newId: deps.newId, now: deps.now };
  }

  const { markChanged, getDriveMeta, markDriveWritten, touchWritten } = createDriveMetaOps(
    deps.store,
    isoNow,
  );

  // SPEC-0007 §38: las asociaciones a objetos custom se guardan por `name` y se resuelven al
  // objectTypeId del entorno destino al aplicar. Las estándar (contacts…/`0-*`) pasan tal cual.
  const standardObjectNames = new Set(STANDARD_OBJECTS.map((o) => o.objectType));
  const schemasCache = new Map<string, Promise<RemoteSchema[]>>();

  function schemasForEnv(projectId: string, env: HubSpotEnvironment): Promise<RemoteSchema[]> {
    const key = `${projectId}|${env}`;
    let pending = schemasCache.get(key);
    if (!pending) {
      pending = deps.schemasApiFor(projectId).listSchemas(env);
      schemasCache.set(key, pending);
    }
    return pending;
  }

  async function resolveAssociations(
    projectId: string,
    associated: string[],
    env: HubSpotEnvironment,
  ): Promise<string[]> {
    const resolved: string[] = [];
    for (const assoc of associated) {
      if (standardObjectNames.has(assoc) || /^0-\d+$/.test(assoc)) {
        resolved.push(assoc);
        continue;
      }
      const remotes = await schemasForEnv(projectId, env);
      const match = remotes.find((r) => r.name === assoc || r.objectTypeId === assoc);
      if (!match) {
        throw new Error(`El objeto asociado «${assoc}» no existe en ${env}; créalo primero.`);
      }
      resolved.push(match.objectTypeId);
    }
    return resolved;
  }

  /** Devuelve el body con `associatedObjects` resuelto al objectTypeId del entorno destino (§38). */
  async function withResolvedAssociations(
    projectId: string,
    body: Record<string, unknown>,
    env: HubSpotEnvironment,
  ): Promise<Record<string, unknown>> {
    const associated = body.associatedObjects as string[] | undefined;
    if (!associated?.length) return body;
    return { ...body, associatedObjects: await resolveAssociations(projectId, associated, env) };
  }

  function listDefinitions(input: ObjectsListSchemasInput): CustomObjectDefinition[] {
    return deps.store.get(input.projectId).definitions;
  }

  function getDefinition(input: ObjectGetSchemaInput): CustomObjectDefinition | null {
    return deps.store.get(input.projectId).definitions.find((d) => d.id === input.objectId) ?? null;
  }

  function upsertDraft(input: ObjectUpsertDraftInput): CustomObjectDefinition {
    const state = deps.store.get(input.projectId);
    const incoming = sanitizeDefinition(input.definition);
    const existing = incoming.id ? state.definitions.find((d) => d.id === incoming.id) : undefined;
    const definition: CustomObjectDefinition = {
      ...incoming,
      id: existing?.id ?? deps.newId(),
      environments: existing?.environments ?? emptyEnvironments(),
      archiveRequested: existing?.archiveRequested,
      createdAt: existing?.createdAt ?? deps.now(),
      updatedAt: deps.now(),
    };
    const definitions = existing
      ? state.definitions.map((d) => (d.id === definition.id ? definition : d))
      : [...state.definitions, definition];
    deps.store.set(input.projectId, { definitions });
    markChanged(input.projectId);
    return definition;
  }

  function requestArchive(input: ObjectGetSchemaInput): ObjectChangeResult {
    const state = deps.store.get(input.projectId);
    const def = state.definitions.find((d) => d.id === input.objectId);
    if (!def) return { success: false, error: 'Objeto no encontrado' };
    if (def.archiveRequested) return { success: true };
    // El archivado se materializa como pendingChange `archive` en cada entorno donde el objeto exista.
    const environments = { ...def.environments };
    for (const env of CUSTOM_OBJECT_ENVIRONMENTS) {
      const envState = def.environments[env];
      environments[env] = envState.objectTypeId
        ? { ...envState, pendingChange: buildArchiveChange(def, changeFactory()) }
        : { ...envState, pendingChange: undefined };
    }
    const definitions = state.definitions.map((d) =>
      d.id === def.id ? { ...d, archiveRequested: true, environments } : d,
    );
    deps.store.set(input.projectId, { definitions });
    markChanged(input.projectId);
    return { success: true };
  }

  function deleteDraft(input: ObjectDeleteDraftInput): ObjectChangeResult {
    const state = deps.store.get(input.projectId);
    deps.store.set(input.projectId, {
      definitions: state.definitions.filter((d) => d.id !== input.objectId),
    });
    markChanged(input.projectId);
    return { success: true };
  }

  async function syncHubspot(input: ObjectsListSchemasInput): Promise<CustomObjectsSyncResult> {
    const api = deps.schemasApiFor(input.projectId);
    const state = deps.store.get(input.projectId);
    const settled = await Promise.allSettled(
      CUSTOM_OBJECT_ENVIRONMENTS.map((env) =>
        api.listSchemas(env).then((remotes) => ({ env, remotes })),
      ),
    );
    // Reconcilia cada entorno accesible; uno inaccesible conserva su estado previo.
    let reconciled = state.definitions;
    for (const result of settled) {
      if (result.status === 'fulfilled') {
        reconciled = reconcileEnvironment(
          reconciled,
          result.value.remotes,
          result.value.env,
          changeFactory(),
        );
      }
    }
    // SPEC-0007 §25: relectura del store tras el await (patrón SPEC-0006 §47).
    const byId = new Map(reconciled.map((d) => [d.id, d]));
    const fresh = deps.store.get(input.projectId);
    deps.store.set(input.projectId, {
      definitions: fresh.definitions.map((d) => byId.get(d.id) ?? d),
    });
    markChanged(input.projectId);
    return summarize(reconciled);
  }

  async function applyChange(input: ObjectApplyChangeInput): Promise<ObjectChangeResult> {
    const env = input.environment;
    const state = deps.store.get(input.projectId);
    const def = state.definitions.find(
      (d) => d.environments[env].pendingChange?.id === input.changeId,
    );
    const change = def?.environments[env].pendingChange;
    if (!def || !change) return { success: false, error: 'Cambio no encontrado' };

    const api = deps.schemasApiFor(input.projectId);
    const current = def.environments[env];
    let nextEnv: EnvSchemaState;

    try {
      if (change.operation === 'archive') {
        if (current.objectTypeId) await api.deleteSchema(current.objectTypeId, env);
        nextEnv = { status: 'absent' };
      } else if (current.objectTypeId) {
        // Existe en el entorno destino -> actualizar.
        const body = await withResolvedAssociations(input.projectId, updateSchemaBody(def), env);
        await api.updateSchema(current.objectTypeId, body, env);
        nextEnv = {
          status: 'created',
          objectTypeId: current.objectTypeId,
          fullyQualifiedName: current.fullyQualifiedName,
        };
      } else {
        // No existe en el entorno destino -> crear (aquí estaba el bug: antes intentaba update).
        const body = await withResolvedAssociations(input.projectId, createSchemaBody(def), env);
        const response = await api.createSchema(body, env);
        const data = response.data as { objectTypeId?: string; fullyQualifiedName?: string };
        nextEnv = {
          status: 'created',
          objectTypeId: data.objectTypeId,
          fullyQualifiedName: data.fullyQualifiedName,
        };
      }
    } catch (error) {
      // Defensa (patrón SPEC-0006 §38): el create chocó con «ya existe» -> reconciliar y actualizar.
      if (change.operation !== 'archive' && isAlreadyExists(error)) {
        try {
          const remote = (await schemasForEnv(input.projectId, env)).find(
            (r) => r.name === def.name,
          );
          if (!remote) return { success: false, error: hubspotErrorMessage(error) };
          const body = await withResolvedAssociations(input.projectId, updateSchemaBody(def), env);
          await api.updateSchema(remote.objectTypeId, body, env);
          nextEnv = {
            status: 'created',
            objectTypeId: remote.objectTypeId,
            fullyQualifiedName: remote.fullyQualifiedName,
          };
        } catch (retryError) {
          return { success: false, error: hubspotErrorMessage(retryError) };
        }
      } else {
        return { success: false, error: hubspotErrorMessage(error) };
      }
    }

    // SPEC-0007 §25: relectura del store tras los await de red (patrón SPEC-0006 §47).
    const fresh = deps.store.get(input.projectId);
    const definitions = fresh.definitions.map((d) =>
      d.id === def.id ? { ...d, environments: { ...d.environments, [env]: nextEnv } } : d,
    );
    deps.store.set(input.projectId, { definitions });
    markChanged(input.projectId);
    return { success: true };
  }

  function discardChange(input: ObjectDiscardChangeInput): ObjectChangeResult {
    const state = deps.store.get(input.projectId);
    const definitions = state.definitions.map((d) => {
      if (
        !CUSTOM_OBJECT_ENVIRONMENTS.some(
          (e) => d.environments[e].pendingChange?.id === input.changeId,
        )
      ) {
        return d;
      }
      const environments = { ...d.environments };
      for (const env of CUSTOM_OBJECT_ENVIRONMENTS) {
        if (environments[env].pendingChange?.id === input.changeId) {
          environments[env] = { ...environments[env], pendingChange: undefined };
        }
      }
      return { ...d, environments };
    });
    deps.store.set(input.projectId, { definitions });
    markChanged(input.projectId);
    return { success: true };
  }

  function applyDriveState(input: { projectId: string }, state: CustomObjectsDriveState): void {
    deps.store.set(input.projectId, { definitions: migrateDefinitions(state.objects) });
    touchWritten(input.projectId);
  }

  return {
    listDefinitions,
    getDefinition,
    upsertDraft,
    requestArchive,
    deleteDraft,
    syncHubspot,
    applyChange,
    discardChange,
    getDriveMeta,
    markDriveWritten,
    applyDriveState,
  };
}

export type CustomObjectService = ReturnType<typeof createCustomObjectService>;
