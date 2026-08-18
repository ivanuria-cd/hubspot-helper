/**
 * Servicio de gestión de formularios (SPEC-0008). Orquesta el store local (inventario, links y
 * cambios), el conector de formularios de HubSpot y los módulos puros de cobertura y cambios.
 * Nunca aplica cambios en HubSpot sin confirmación explícita del usuario y entorno.
 */
import type {
  FormAddMissingFieldsInput,
  FormApplyChangeInput,
  FormApplyChangeResult,
  FormChange,
  FormCoverageInput,
  FormCoverageReport,
  FormCreateDefinitionInput,
  FormDiscardChangeInput,
  FormEnvMapping,
  FormGetInput,
  FormLinkDeleteInput,
  FormLinksListInput,
  FormLinkUpsertInput,
  FormOriginLink,
  FormsListInput,
  FormsOperationResult,
  FormsSyncInput,
  FormsSyncResult,
  FormEditPendingChangeInput,
  FormUpdateDefinitionInput,
  HubSpotForm,
} from '@shared/types/forms';
import type { DataOrigin, PropertyEntry } from '@shared/types/properties';
import type { SubscriptionType } from '@shared/types/forms';
import type { HubSpotEnvironment } from '@shared/types/hubspot';
import type { SchemasApi } from '../connectors/hubspot/schemas';
import type { PropertiesApi } from '../connectors/hubspot/properties';
import type { FormsApi } from '../connectors/hubspot/forms';
import { hubspotErrorMessage as sharedHubspotErrorMessage } from '../connectors/hubspot/errors';
import type { SubscriptionsApi } from '../connectors/hubspot/subscriptions';
import type { FormsStore } from './store';
import type { FormsDriveState } from './drive-state';
import { buildCoverageReport, missingItems } from './coverage';
import {
  applyEditsToFormPayload,
  buildAddFieldsChange,
  buildCreateFormChange,
  buildUpdateFormChange,
  consentMissingRequired,
  enforceGroupSize,
  ensureRequiredFormFields,
  formPayloadFieldCount,
  markApplied,
  mergeConsentTemplate,
} from './pending-changes';
import { createDriveMetaOps } from '../shared/drive-meta-ops';

export interface FormServiceDeps {
  store: FormsStore;
  formsApiFor: (projectId: string) => FormsApi;
  subscriptionsApiFor: (projectId: string) => SubscriptionsApi;
  entriesFor: (projectId: string) => PropertyEntry[];
  originsFor: (projectId: string) => DataOrigin[];
  activeEnvironment: (projectId: string) => HubSpotEnvironment;
  schemasApiFor: (projectId: string) => SchemasApi;
  propertiesApiFor: (projectId: string) => PropertiesApi;
  newId: () => string;
  now: () => string;
}

// Versión compartida en el conector (SPEC-0003 §19): añade el mapeo 401/403/429/409/400
// del que esta feature carecía.
function hubspotErrorMessage(error: unknown): string {
  return sharedHubspotErrorMessage(error, 'El formulario');
}

export function createFormService(deps: FormServiceDeps) {
  const isoNow = deps.now;

  function changeFactory() {
    return { newId: deps.newId, now: deps.now };
  }

  const { markChanged, getDriveMeta, markDriveWritten, touchWritten } = createDriveMetaOps(
    deps.store,
    isoNow,
  );

  /** Localiza (o crea) la entrada del diccionario para un form del inventario en el entorno activo (§41). */
  function ensureMappingForForm(
    mappings: FormEnvMapping[],
    form: HubSpotForm,
    env: HubSpotEnvironment,
  ): { mappings: FormEnvMapping[]; key: string } {
    const existing = mappings.find((m) => m.ids[env] === form.id);
    if (existing) return { mappings, key: existing.key };
    const entry: FormEnvMapping = { key: deps.newId(), name: form.name, ids: { [env]: form.id } };
    return { mappings: [...mappings, entry], key: entry.key };
  }

  /** Id del formulario en el entorno destino, del diccionario (o el `formId` legacy del cambio, §41). */
  function resolveFormId(
    mappings: FormEnvMapping[],
    change: FormChange,
    env: HubSpotEnvironment,
  ): string | undefined {
    // Con localFormId (cambio del diccionario), el id SOLO sale del diccionario para ESE entorno;
    // no se cae al `formId` (que es el del entorno activo y reintroduciría el bug §41). Sin
    // localFormId (cambio legacy anterior al diccionario) se usa el `formId`.
    if (change.localFormId) {
      return mappings.find((m) => m.key === change.localFormId)?.ids[env];
    }
    return change.formId;
  }

  /** Registra el id devuelto por HubSpot en la entrada del diccionario del cambio, para ese entorno (§41). */
  function upsertMappingId(
    mappings: FormEnvMapping[],
    change: FormChange,
    env: HubSpotEnvironment,
    id: string,
  ): FormEnvMapping[] {
    const name = ((change.payload as { name?: string })?.name ?? '').toString();
    const key = change.localFormId;
    if (key) {
      const idx = mappings.findIndex((m) => m.key === key);
      if (idx >= 0) {
        const entry = mappings[idx]!;
        return mappings.map((m, i) =>
          i === idx ? { ...entry, ids: { ...entry.ids, [env]: id } } : m,
        );
      }
      return [...mappings, { key, name, ids: { [env]: id } }];
    }
    return [...mappings, { key: deps.newId(), name, ids: { [env]: id } }];
  }

  function listMappings(projectId: string): FormEnvMapping[] {
    return deps.store.get(projectId).mappings;
  }

  // SPEC-0008 §42: los campos sobre objetos custom llevan el `name` (o un id de otro entorno); al
  // aplicar se resuelve el objectTypeId del entorno destino. Los estándar (`0-*`) pasan tal cual.
  const objectTypeCache = new Map<string, string>();

  async function resolveFieldObjectTypeId(
    projectId: string,
    objectTypeId: string,
    environment: HubSpotEnvironment,
  ): Promise<string> {
    if (/^0-\d+$/.test(objectTypeId)) return objectTypeId;
    const cacheKey = `${projectId}|${environment}|${objectTypeId}`;
    const cached = objectTypeCache.get(cacheKey);
    if (cached) return cached;
    const remotes = await deps.schemasApiFor(projectId).listSchemas(environment);
    const match = remotes.find((r) => r.name === objectTypeId || r.objectTypeId === objectTypeId);
    if (!match) {
      throw new Error(
        `El objeto custom «${objectTypeId}» no existe en ${environment}; créalo primero.`,
      );
    }
    objectTypeCache.set(cacheKey, match.objectTypeId);
    return match.objectTypeId;
  }

  /**
   * SPEC-0008 §43: comprueba que las propiedades de los campos existen en el entorno destino.
   * La Forms API devuelve «internal error» sin decir qué campo falla; validar antes permite
   * listar las que faltan. Best-effort: si el listado falla (permisos), no bloquea el apply.
   */
  async function missingProperties(
    projectId: string,
    payload: Record<string, unknown>,
    environment: HubSpotEnvironment,
  ): Promise<string[]> {
    const groups = payload.fieldGroups as
      | Array<{ fields?: Array<{ objectTypeId?: string; name?: string }> }>
      | undefined;
    if (!groups) return [];
    const byObject = new Map<string, Set<string>>();
    for (const group of groups) {
      for (const field of group.fields ?? []) {
        if (!field?.name || !field.objectTypeId) continue;
        const set = byObject.get(field.objectTypeId) ?? new Set<string>();
        set.add(field.name);
        byObject.set(field.objectTypeId, set);
      }
    }
    const api = deps.propertiesApiFor(projectId);
    const missing: string[] = [];
    for (const [objectType, names] of byObject) {
      try {
        const remotes = await api.listProperties(objectType, environment);
        const known = new Set(remotes.map((r) => r.name));
        for (const name of names) if (!known.has(name)) missing.push(name);
      } catch {
        // Sin permisos de lectura: no se bloquea el apply (comportamiento previo).
      }
    }
    return missing;
  }

  /** Reescribe el objectTypeId de cada campo del payload al del entorno destino (§42). */
  async function resolveFieldObjectTypes(
    projectId: string,
    payload: Record<string, unknown>,
    environment: HubSpotEnvironment,
  ): Promise<Record<string, unknown>> {
    const groups = payload.fieldGroups as
      | Array<{ fields?: Array<Record<string, unknown>> }>
      | undefined;
    if (!groups) return payload;
    const fieldGroups = await Promise.all(
      groups.map(async (group) => ({
        ...group,
        fields: group.fields
          ? await Promise.all(
              group.fields.map(async (field) =>
                typeof field.objectTypeId === 'string'
                  ? {
                      ...field,
                      objectTypeId: await resolveFieldObjectTypeId(
                        projectId,
                        field.objectTypeId,
                        environment,
                      ),
                    }
                  : field,
              ),
            )
          : group.fields,
      })),
    );
    return { ...payload, fieldGroups };
  }

  function listForms(input: FormsListInput): HubSpotForm[] {
    return deps.store.get(input.projectId).forms;
  }

  async function syncHubspot(input: FormsSyncInput): Promise<FormsSyncResult> {
    const state = deps.store.get(input.projectId);
    const api = deps.formsApiFor(input.projectId);
    const remote = await api.listForms();
    if (input.includeLegacyV2) {
      try {
        const legacy = await api.listLegacyForms();
        const known = new Set(remote.map((form) => form.id));
        remote.push(...legacy.filter((form) => !known.has(form.id)));
      } catch {
        // La API legacy v2 puede no estar disponible; el sync sigue con v3.
      }
    }
    const existingIds = new Set(state.forms.map((form) => form.id));
    let imported = 0;
    let updated = 0;
    for (const form of remote) {
      if (existingIds.has(form.id)) updated += 1;
      else imported += 1;
    }
    deps.store.set(input.projectId, { ...state, forms: remote });
    markChanged(input.projectId);
    return { imported, updated };
  }

  async function getForm(input: FormGetInput): Promise<HubSpotForm> {
    const found = deps.store.get(input.projectId).forms.find((form) => form.id === input.formId);
    if (found) return found;
    return deps.formsApiFor(input.projectId).getForm(input.formId);
  }

  function listLinks(input: FormLinksListInput): FormOriginLink[] {
    return deps.store.get(input.projectId).links;
  }

  function upsertLink(input: FormLinkUpsertInput): FormOriginLink {
    // SPEC-0008 §29: mismos requisitos que createDefinition — los orígenes deben existir.
    assertOriginsExist(input.projectId, input.link.originIds);
    const state = deps.store.get(input.projectId);
    const incoming = input.link;
    const existing = incoming.id ? state.links.find((link) => link.id === incoming.id) : undefined;
    const link: FormOriginLink = {
      id: existing?.id ?? deps.newId(),
      formId: incoming.formId,
      originIds: incoming.originIds,
      objectType: incoming.objectType,
      createdAt: existing?.createdAt ?? deps.now(),
    };
    const links = existing
      ? state.links.map((l) => (l.id === link.id ? link : l))
      : [...state.links, link];
    deps.store.set(input.projectId, { ...state, links });
    markChanged(input.projectId);
    return link;
  }

  function deleteLink(input: FormLinkDeleteInput): FormsOperationResult {
    const state = deps.store.get(input.projectId);
    deps.store.set(input.projectId, {
      ...state,
      links: state.links.filter((link) => link.id !== input.linkId),
    });
    markChanged(input.projectId);
    return { success: true };
  }

  /** Informe de cobertura por origen asociado al formulario (uno o el filtrado por originId). */
  function coverage(input: FormCoverageInput): FormCoverageReport[] {
    const state = deps.store.get(input.projectId);
    const form = state.forms.find((f) => f.id === input.formId);
    if (!form) return [];
    const entries = deps.entriesFor(input.projectId);
    const links = state.links.filter((link) => link.formId === input.formId);
    const reports: FormCoverageReport[] = [];
    for (const link of links) {
      for (const originId of link.originIds) {
        if (input.originId && originId !== input.originId) continue;
        reports.push(buildCoverageReport(form, entries, originId, link.objectType));
      }
    }
    return reports;
  }

  /** Valida que cada originId exista en los orígenes del proyecto (SPEC-0006, §22). */
  function assertOriginsExist(projectId: string, originIds: string[] | undefined): void {
    if (!originIds || originIds.length === 0) return;
    const known = new Set(deps.originsFor(projectId).map((origin) => origin.id));
    const unknown = originIds.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      throw new Error(`Origen(es) inexistente(s): ${unknown.join(', ')}`);
    }
  }

  function createDefinition(input: FormCreateDefinitionInput): FormChange {
    assertOriginsExist(input.projectId, input.definition?.originIds);
    const state = deps.store.get(input.projectId);
    const change = buildCreateFormChange(input.definition, changeFactory());
    deps.store.set(input.projectId, { ...state, changes: [...state.changes, change] });
    markChanged(input.projectId);
    return change;
  }

  /** Prepara un cambio `update_form` a partir del formulario actual y las ediciones (§21). */
  function updateDefinition(input: FormUpdateDefinitionInput): FormChange {
    const state = deps.store.get(input.projectId);
    const form = state.forms.find((f) => f.id === input.formId);
    if (!form) throw new Error('Formulario no encontrado');
    const { mappings, key } = ensureMappingForForm(
      state.mappings,
      form,
      deps.activeEnvironment(input.projectId),
    );
    const change: FormChange = {
      ...buildUpdateFormChange(form, input.edits ?? {}, changeFactory()),
      localFormId: key,
    };
    deps.store.set(input.projectId, { ...state, mappings, changes: [...state.changes, change] });
    markChanged(input.projectId);
    return change;
  }

  /** Edita el payload (y, en create_form, los orígenes) de un cambio pendiente no aplicado (§23). */
  function updatePendingChange(input: FormEditPendingChangeInput): FormChange {
    const state = deps.store.get(input.projectId);
    const change = state.changes.find((c) => c.id === input.changeId);
    if (!change) throw new Error('Cambio no encontrado');
    if (change.appliedToSandbox || change.appliedToProduction) {
      throw new Error('No se puede editar un cambio ya aplicado; descártalo y recréalo.');
    }
    const isAddFields = change.operation === 'add_fields';
    const base = (change.payload ?? {}) as Record<string, unknown>;
    const newPayload = applyEditsToFormPayload(base, input.edits ?? {}, { isAddFields });

    let createContext = change.createContext;
    if (change.operation === 'create_form' && input.originIds) {
      assertOriginsExist(input.projectId, input.originIds);
      createContext = {
        originIds: input.originIds,
        objectType: change.createContext?.objectType ?? 'contacts',
      };
    }

    const count = formPayloadFieldCount(newPayload);
    const name = String(newPayload.name ?? '');
    const summary =
      change.operation === 'add_fields'
        ? `Añadir ${count} campo(s) al formulario`
        : `${change.operation === 'create_form' ? 'Crear' : 'Editar'} formulario «${name}» (${count} campos)`;

    const updated: FormChange = { ...change, payload: newPayload, createContext, summary };
    deps.store.set(input.projectId, {
      ...state,
      changes: state.changes.map((c) => (c.id === change.id ? updated : c)),
    });
    markChanged(input.projectId);
    return updated;
  }

  function addMissingFields(input: FormAddMissingFieldsInput): FormChange {
    const state = deps.store.get(input.projectId);
    const form = state.forms.find((f) => f.id === input.formId);
    if (!form) throw new Error('Formulario no encontrado');
    const link = state.links.find(
      (l) => l.formId === input.formId && l.originIds.includes(input.originId),
    );
    if (!link) throw new Error('El formulario no está asociado a ese origen');
    const entries = deps.entriesFor(input.projectId);
    const report = buildCoverageReport(form, entries, input.originId, link.objectType);
    const { mappings, key } = ensureMappingForForm(
      state.mappings,
      form,
      deps.activeEnvironment(input.projectId),
    );
    const change: FormChange = {
      ...buildAddFieldsChange(form, link.objectType, missingItems(report), changeFactory()),
      localFormId: key,
    };
    deps.store.set(input.projectId, { ...state, mappings, changes: [...state.changes, change] });
    markChanged(input.projectId);
    return change;
  }

  function listPendingChanges(projectId: string): FormChange[] {
    return deps.store.get(projectId).changes;
  }

  function listSubscriptionTypes(input: FormsListInput): Promise<SubscriptionType[]> {
    return deps.subscriptionsApiFor(input.projectId).listDefinitions();
  }

  /**
   * Para create_form/update_form con consentimiento != none: completa privacyText/checkboxes que
   * falten desde una plantilla del portal y devuelve el payload listo o un error si sigue incompleto (§24).
   */
  async function consentReadyPayload(
    projectId: string,
    payload: Record<string, unknown>,
  ): Promise<{ payload: Record<string, unknown> } | { error: string }> {
    const lco = payload.legalConsentOptions as Record<string, unknown> | undefined;
    if (consentMissingRequired(lco).length === 0) return { payload };
    const template = await deps.formsApiFor(projectId).getConsentTemplate(String(lco?.type ?? ''));
    const merged = mergeConsentTemplate(lco ?? {}, template);
    const missing = consentMissingRequired(merged);
    if (missing.length > 0) {
      return {
        error: `Faltan campos de consentimiento (${missing.join(', ')}). Indícalos en el editor o crea un formulario plantilla con ese consentimiento en HubSpot.`,
      };
    }
    return { payload: { ...payload, legalConsentOptions: merged } };
  }

  async function applyChange(input: FormApplyChangeInput): Promise<FormApplyChangeResult> {
    const state = deps.store.get(input.projectId);
    const change = state.changes.find((c) => c.id === input.changeId);
    if (!change) return { success: false, error: 'Cambio no encontrado' };

    const env = input.environment;
    const api = deps.formsApiFor(input.projectId);
    let resultFormId = change.formId;
    let newLink: FormOriginLink | undefined;

    try {
      if (change.operation === 'create_form') {
        const ready = await consentReadyPayload(
          input.projectId,
          change.payload as Record<string, unknown>,
        );
        if ('error' in ready) return { success: false, error: ready.error };
        const resolved = await resolveFieldObjectTypes(input.projectId, ready.payload, env);
        const missing = await missingProperties(input.projectId, resolved, env);
        if (missing.length > 0) {
          return {
            success: false,
            error: `Faltan propiedades en ${env}: ${missing.join(', ')}. Créalas antes de aplicar el formulario.`,
          };
        }
        const response = await api.createForm(
          enforceGroupSize(ensureRequiredFormFields(resolved, deps.now())),
          env,
        );
        const data = response.data as { id?: string };
        resultFormId = data.id ?? resultFormId;
        if (resultFormId && change.createContext) {
          newLink = {
            id: deps.newId(),
            formId: resultFormId,
            originIds: change.createContext.originIds,
            objectType: change.createContext.objectType,
            createdAt: deps.now(),
          };
        }
      } else {
        // update_form / add_fields: el id del formulario en el entorno DESTINO sale del diccionario (§41).
        const targetId = resolveFormId(state.mappings, change, env);
        if (!targetId) {
          return {
            success: false,
            error: `El formulario aún no existe en ${env}; aplica antes su creación en ese entorno.`,
          };
        }
        resultFormId = targetId;
        let payload = change.payload as Record<string, unknown>;
        if (change.operation === 'update_form') {
          const ready = await consentReadyPayload(input.projectId, payload);
          if ('error' in ready) return { success: false, error: ready.error };
          payload = ready.payload;
        }
        const resolved = await resolveFieldObjectTypes(input.projectId, payload, env);
        const missing = await missingProperties(input.projectId, resolved, env);
        if (missing.length > 0) {
          return {
            success: false,
            error: `Faltan propiedades en ${env}: ${missing.join(', ')}. Créalas antes de aplicar el formulario.`,
          };
        }
        await api.patchForm(
          targetId,
          enforceGroupSize(ensureRequiredFormFields(resolved, deps.now())),
          env,
        );
      }
    } catch (error) {
      return { success: false, error: hubspotErrorMessage(error) };
    }

    const applied = markApplied({ ...change, formId: resultFormId }, env);
    // SPEC-0006 §47: relectura del store tras los await de red.
    const fresh = deps.store.get(input.projectId);
    const mappings =
      change.operation === 'create_form' && resultFormId
        ? upsertMappingId(fresh.mappings, change, env, resultFormId)
        : fresh.mappings;
    deps.store.set(input.projectId, {
      ...fresh,
      changes: fresh.changes.map((c) => (c.id === change.id ? applied : c)),
      links: newLink ? [...fresh.links, newLink] : fresh.links,
      mappings,
    });
    markChanged(input.projectId);
    return { success: true, formId: resultFormId };
  }

  function discardChange(input: FormDiscardChangeInput): FormsOperationResult {
    const state = deps.store.get(input.projectId);
    deps.store.set(input.projectId, {
      ...state,
      changes: state.changes.filter((c) => c.id !== input.changeId),
    });
    markChanged(input.projectId);
    return { success: true };
  }

  function applyDriveState(input: { projectId: string }, state: FormsDriveState): void {
    const current = deps.store.get(input.projectId);
    deps.store.set(input.projectId, {
      ...current,
      forms: state.forms,
      links: state.links,
      mappings: state.mappings ?? [],
    });
    touchWritten(input.projectId);
  }

  return {
    listForms,
    syncHubspot,
    getForm,
    listLinks,
    upsertLink,
    deleteLink,
    coverage,
    createDefinition,
    updateDefinition,
    updatePendingChange,
    addMissingFields,
    listPendingChanges,
    listMappings,
    listSubscriptionTypes,
    applyChange,
    discardChange,
    getDriveMeta,
    markDriveWritten,
    applyDriveState,
  };
}

export type FormService = ReturnType<typeof createFormService>;
