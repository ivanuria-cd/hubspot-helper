/**
 * Contrato de la gestión de objetos custom de HubSpot (SPEC-0007), compartido entre
 * main, preload y renderer. La creación/edición/archivado del schema se modela como
 * cambios pendientes revisables (sandbox→producción). HubSpot asigna `objectTypeId`
 * distinto por entorno, y desde SPEC-0007 §34 el estado y el cambio pendiente se
 * guardan POR ENTORNO (`environments`): un objeto puede existir en sandbox y no en
 * producción, y cada entorno se reconcilia por `name` de forma independiente.
 */
import type { HsPropertyOption, HsPropertyType } from '@shared/types/properties';
import type { HubSpotEnvironment } from '@shared/types/hubspot';

/** Propiedad inicial del objeto (superset del def de SPEC-0006: añade hasUniqueValue). */
export interface CustomObjectPropertyDef {
  name: string;
  label: string;
  type: HsPropertyType;
  fieldType: string;
  groupName?: string;
  options?: HsPropertyOption[];
  hasUniqueValue?: boolean;
}

export interface ObjectLabels {
  singular: string;
  plural: string;
}

/** Ids asignados por HubSpot, por entorno (no idempotentes entre portales). Legacy v1 (§34 migración). */
export interface EnvScopedId {
  sandbox?: string;
  production?: string;
}

export type SchemaChangeOperation = 'create' | 'update_schema' | 'archive';

export interface SchemaChange {
  id: string;
  objectId: string;
  operation: SchemaChangeOperation;
  summary: string;
  payload: unknown;
  appliedToSandbox: boolean;
  appliedToProduction: boolean;
  createdAt: string;
}

/** Estado del objeto EN UN ENTORNO concreto (SPEC-0007 §34). */
export type EnvObjectStatus = 'absent' | 'created' | 'divergent';

export interface EnvSchemaState {
  status: EnvObjectStatus;
  objectTypeId?: string;
  fullyQualifiedName?: string;
  /** Operación que falta aplicar en ESE entorno (create/update_schema/archive), o ausente. */
  pendingChange?: SchemaChange;
}

/** Estado derivado (solo presentación: badge de lista y resumen). */
export type CustomObjectStatus = 'draft' | 'created' | 'divergent' | 'archived';

export interface CustomObjectDefinition {
  id: string;
  name: string;
  description?: string;
  labels: ObjectLabels;
  primaryDisplayProperty: string;
  secondaryDisplayProperties?: string[];
  searchableProperties?: string[];
  requiredProperties: string[];
  associatedObjects?: string[];
  properties: CustomObjectPropertyDef[];
  allowSensitiveProperties?: boolean;
  environments: Record<HubSpotEnvironment, EnvSchemaState>;
  archiveRequested?: boolean;
  createdAt: string;
  updatedAt: string;
}

export const CUSTOM_OBJECT_ENVIRONMENTS: HubSpotEnvironment[] = ['sandbox', 'production'];

export function emptyEnvironments(): Record<HubSpotEnvironment, EnvSchemaState> {
  return { sandbox: { status: 'absent' }, production: { status: 'absent' } };
}

/** Resumen global para el badge de la lista (SPEC-0007 §34.4). */
export function deriveStatus(def: CustomObjectDefinition): CustomObjectStatus {
  if (def.archiveRequested) return 'archived';
  // Tolerante a `environments` ausente (datos legacy o mocks parciales); en runtime el store migra.
  const envs = CUSTOM_OBJECT_ENVIRONMENTS.map((env) => def.environments?.[env]);
  if (envs.some((e) => e?.status === 'divergent')) return 'divergent';
  if (envs.some((e) => e?.status === 'created')) return 'created';
  return 'draft';
}

/** Cambios pendientes de todos los entornos (uno por entorno como máximo). */
export function pendingChangesOf(def: CustomObjectDefinition): SchemaChange[] {
  return CUSTOM_OBJECT_ENVIRONMENTS.map((env) => def.environments?.[env]?.pendingChange).filter(
    (change): change is SchemaChange => Boolean(change),
  );
}

export interface CustomObjectsSyncResult {
  created: number;
  divergent: number;
  draft: number;
}

export interface ObjectsListSchemasInput {
  projectId: string;
}

export interface ObjectGetSchemaInput {
  projectId: string;
  objectId: string;
}

export interface ObjectUpsertDraftInput {
  projectId: string;
  definition: Omit<
    CustomObjectDefinition,
    'id' | 'environments' | 'archiveRequested' | 'createdAt' | 'updatedAt'
  > & { id?: string };
}

export interface ObjectDeleteDraftInput {
  projectId: string;
  objectId: string;
}

export interface ObjectApplyChangeInput {
  projectId: string;
  changeId: string;
  environment: HubSpotEnvironment;
}

export interface ObjectDiscardChangeInput {
  projectId: string;
  changeId: string;
}

export interface ObjectChangeResult {
  success: boolean;
  error?: string;
}
