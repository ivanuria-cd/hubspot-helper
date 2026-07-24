/**
 * Reconciliación entre las definiciones locales de objetos custom y el estado real de HubSpot
 * (SPEC-0007 §34). Reconcilia UN entorno cada vez: reescribe solo `environments[env]` (status +
 * objectTypeId + fullyQualifiedName + pendingChange) y preserva el otro entorno. La identificación
 * es por `name` dentro del entorno (el `objectTypeId` difiere entre portales).
 */
import {
  deriveStatus,
  type CustomObjectDefinition,
  type CustomObjectsSyncResult,
  type EnvSchemaState,
} from '@shared/types/custom-objects';
import type { HubSpotEnvironment } from '@shared/types/hubspot';
import type { RemoteSchema } from '../connectors/hubspot/schemas';
import {
  buildArchiveChange,
  buildCreateChange,
  diffSchema,
  preserveIdentityOne,
  type ChangeFactoryDeps,
} from './changes';

/** Estado de un objeto en un entorno concreto, a partir del schema remoto (o su ausencia). */
export function reconcileEnvironmentState(
  def: CustomObjectDefinition,
  remote: RemoteSchema | undefined,
  deps: ChangeFactoryDeps,
): EnvSchemaState {
  return remote
    ? reconcileExisting(def, remote, deps)
    : {
        status: 'absent',
        pendingChange: def.archiveRequested ? undefined : buildCreateChange(def, deps),
      };
}

function reconcileExisting(
  def: CustomObjectDefinition,
  remote: RemoteSchema,
  deps: ChangeFactoryDeps,
): EnvSchemaState {
  const base = {
    objectTypeId: remote.objectTypeId,
    fullyQualifiedName: remote.fullyQualifiedName,
  };
  if (def.archiveRequested) {
    return { ...base, status: 'created', pendingChange: buildArchiveChange(def, deps) };
  }
  const diffs = diffSchema(def, remote, deps);
  if (diffs.length === 0) return { ...base, status: 'created' };
  return { ...base, status: 'divergent', pendingChange: diffs[0] };
}

/** Reconcilia todas las definiciones contra los remotos de UN entorno; preserva el otro entorno. */
export function reconcileEnvironment(
  definitions: CustomObjectDefinition[],
  remotes: RemoteSchema[],
  environment: HubSpotEnvironment,
  deps: ChangeFactoryDeps,
): CustomObjectDefinition[] {
  const remoteByName = new Map(remotes.map((remote) => [remote.name, remote]));
  return definitions.map((def) => {
    const previous = def.environments[environment];
    const next = reconcileEnvironmentState(def, remoteByName.get(def.name), deps);
    const pendingChange = next.pendingChange
      ? preserveIdentityOne(next.pendingChange, previous.pendingChange)
      : undefined;
    return {
      ...def,
      environments: { ...def.environments, [environment]: { ...next, pendingChange } },
    };
  });
}

export function summarize(definitions: CustomObjectDefinition[]): CustomObjectsSyncResult {
  let created = 0;
  let divergent = 0;
  let draft = 0;
  for (const def of definitions) {
    const status = deriveStatus(def);
    if (status === 'divergent') divergent += 1;
    else if (status === 'created') created += 1;
    else if (status === 'draft') draft += 1;
  }
  return { created, divergent, draft };
}
