/**
 * Migración del modelo de objetos custom v1 (status/pendingChanges/objectTypeId globales) al
 * v2 con estado POR ENTORNO (SPEC-0007 §34). Se aplica al leer del store, del documento de
 * Drive companion y del archivo `.rvproj`. Es idempotente: una definición v2 se devuelve tal cual.
 */
import type {
  CustomObjectDefinition,
  EnvSchemaState,
  SchemaChange,
} from '@shared/types/custom-objects';
import type { HubSpotEnvironment } from '@shared/types/hubspot';

interface LegacyDefinition {
  objectTypeId?: { sandbox?: string; production?: string };
  fullyQualifiedName?: { sandbox?: string; production?: string };
  status?: string;
  pendingChanges?: SchemaChange[];
  environments?: unknown;
  [key: string]: unknown;
}

function isV2(raw: LegacyDefinition | CustomObjectDefinition): raw is CustomObjectDefinition {
  return Boolean((raw as LegacyDefinition).environments);
}

export function migrateDefinition(
  raw: CustomObjectDefinition | LegacyDefinition,
): CustomObjectDefinition {
  if (isV2(raw)) return raw;
  const old = raw as LegacyDefinition;
  const archiveRequested =
    old.status === 'archived' || (old.pendingChanges ?? []).some((c) => c.operation === 'archive');

  const mk = (env: HubSpotEnvironment): EnvSchemaState => {
    const objectTypeId = old.objectTypeId?.[env];
    const fullyQualifiedName = old.fullyQualifiedName?.[env];
    const notApplied = (old.pendingChanges ?? []).find((c) =>
      env === 'sandbox' ? !c.appliedToSandbox : !c.appliedToProduction,
    );
    if (!objectTypeId) {
      return { status: 'absent', pendingChange: archiveRequested ? undefined : notApplied };
    }
    return {
      status: old.status === 'divergent' ? 'divergent' : 'created',
      objectTypeId,
      fullyQualifiedName,
      pendingChange: archiveRequested || old.status === 'divergent' ? notApplied : undefined,
    };
  };

  const {
    objectTypeId: _objectTypeId,
    fullyQualifiedName: _fullyQualifiedName,
    status: _status,
    pendingChanges: _pendingChanges,
    ...rest
  } = old;
  return {
    ...(rest as Omit<CustomObjectDefinition, 'environments' | 'archiveRequested'>),
    environments: { sandbox: mk('sandbox'), production: mk('production') },
    archiveRequested,
  };
}

export function migrateDefinitions(
  defs: Array<CustomObjectDefinition | LegacyDefinition>,
): CustomObjectDefinition[] {
  return defs.map(migrateDefinition);
}
