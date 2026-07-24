import { describe, it, expect, vi } from 'vitest';
import { createCustomObjectService } from './service';
import { createMemoryCustomObjectStore } from './store';
import type { SchemasApi, RemoteSchema } from '../connectors/hubspot/schemas';
import { deriveStatus, type ObjectUpsertDraftInput } from '@shared/types/custom-objects';

let counter = 0;
function makeService(
  schemas: Partial<SchemasApi>,
  environment: 'sandbox' | 'production' = 'sandbox',
) {
  const store = createMemoryCustomObjectStore();
  const service = createCustomObjectService({
    store,
    schemasApiFor: () => schemas as SchemasApi,
    activeEnvironment: () => environment,
    newId: () => `id-${(counter += 1)}`,
    now: () => '2026-06-16T00:00:00.000Z',
  });
  return { store, service };
}

const draft: ObjectUpsertDraftInput['definition'] = {
  name: 'machine',
  labels: { singular: 'Máquina', plural: 'Máquinas' },
  primaryDisplayProperty: 'model',
  requiredProperties: ['model'],
  properties: [{ name: 'model', label: 'Modelo', type: 'string', fieldType: 'text' }],
};

function remote(over: Partial<RemoteSchema> = {}): RemoteSchema {
  return {
    objectTypeId: '2-1',
    fullyQualifiedName: 'p1_machine',
    name: 'machine',
    labels: { singular: 'Máquina', plural: 'Máquinas' },
    primaryDisplayProperty: 'model',
    requiredProperties: ['model'],
    secondaryDisplayProperties: [],
    searchableProperties: [],
    archived: false,
    ...over,
  };
}

const firstDef = (service: ReturnType<typeof makeService>['service']) =>
  service.listDefinitions({ projectId: 'p1' })[0]!;

describe('createCustomObjectService', () => {
  it('upsertDraft crea un borrador con estado draft', () => {
    const { service } = makeService({});
    const created = service.upsertDraft({ projectId: 'p1', definition: draft });
    expect(deriveStatus(created)).toBe('draft');
    expect(created.id).toBeTruthy();
    expect(service.listDefinitions({ projectId: 'p1' })).toHaveLength(1);
  });

  it('sync marca create por entorno cuando no existe en el portal', async () => {
    const { service } = makeService({ listSchemas: vi.fn(() => Promise.resolve([])) });
    service.upsertDraft({ projectId: 'p1', definition: draft });
    const summary = await service.syncHubspot({ projectId: 'p1' });
    expect(summary.draft).toBe(1);
    const def = firstDef(service);
    expect(def.environments.sandbox.pendingChange?.operation).toBe('create');
    expect(def.environments.production.pendingChange?.operation).toBe('create');
  });

  it('applyChange create guarda el objectTypeId del entorno y no toca el otro', async () => {
    const createSchema = vi.fn(() =>
      Promise.resolve({
        status: 201,
        data: { objectTypeId: '2-7', fullyQualifiedName: 'p1_machine' },
      }),
    );
    const { service } = makeService({
      listSchemas: vi.fn(() => Promise.resolve([])),
      createSchema,
    });
    service.upsertDraft({ projectId: 'p1', definition: draft });
    await service.syncHubspot({ projectId: 'p1' });
    const changeId = firstDef(service).environments.sandbox.pendingChange!.id;

    const result = await service.applyChange({ projectId: 'p1', changeId, environment: 'sandbox' });

    expect(result.success).toBe(true);
    expect(createSchema).toHaveBeenCalled();
    const def = firstDef(service);
    expect(def.environments.sandbox.objectTypeId).toBe('2-7');
    expect(def.environments.sandbox.status).toBe('created');
    expect(def.environments.production.objectTypeId).toBeUndefined();
  });

  it('applyChange crea en el entorno destino aunque el objeto exista en el otro (bug §34)', async () => {
    // Existe en sandbox pero NO en producción: aplicar en producción debe CREAR, no fallar.
    const listSchemas = vi.fn((env?: string) =>
      Promise.resolve(env === 'sandbox' ? [remote()] : []),
    );
    const createSchema = vi.fn(() =>
      Promise.resolve({
        status: 201,
        data: { objectTypeId: '2-prod', fullyQualifiedName: 'p1_machine' },
      }),
    );
    const { service } = makeService({ listSchemas, createSchema });
    service.upsertDraft({ projectId: 'p1', definition: draft });
    await service.syncHubspot({ projectId: 'p1' });
    const def = firstDef(service);
    expect(def.environments.sandbox.status).toBe('created');
    expect(def.environments.production.pendingChange?.operation).toBe('create');

    const result = await service.applyChange({
      projectId: 'p1',
      changeId: def.environments.production.pendingChange!.id,
      environment: 'production',
    });

    expect(result.success).toBe(true);
    expect(createSchema).toHaveBeenCalled();
    expect(firstDef(service).environments.production.objectTypeId).toBe('2-prod');
  });

  it('applyChange absorbe «ya existe»: reconcilia y actualiza (patrón §38)', async () => {
    let listCall = 0;
    const listSchemas = vi.fn(() => {
      listCall += 1;
      // Las 2 del sync (sandbox+producción) vacías; la del catch devuelve el remoto.
      return Promise.resolve(listCall <= 2 ? [] : [remote({ objectTypeId: '2-x' })]);
    });
    const createSchema = vi.fn(() =>
      Promise.reject({ response: { status: 409, data: { category: 'OBJECT_ALREADY_EXISTS' } } }),
    );
    const updateSchema = vi.fn(() => Promise.resolve({ status: 200, data: {} }));
    const { service } = makeService({ listSchemas, createSchema, updateSchema });
    service.upsertDraft({ projectId: 'p1', definition: draft });
    await service.syncHubspot({ projectId: 'p1' });
    const changeId = firstDef(service).environments.sandbox.pendingChange!.id;

    const result = await service.applyChange({ projectId: 'p1', changeId, environment: 'sandbox' });

    expect(result.success).toBe(true);
    expect(updateSchema).toHaveBeenCalled();
    expect(firstDef(service).environments.sandbox.objectTypeId).toBe('2-x');
  });

  it('applyChange propaga el mensaje real del error 4xx de HubSpot', async () => {
    const createSchema = vi.fn(() =>
      Promise.reject({ response: { data: { message: 'name in use' } } }),
    );
    const { service } = makeService({
      listSchemas: vi.fn(() => Promise.resolve([])),
      createSchema,
    });
    service.upsertDraft({ projectId: 'p1', definition: draft });
    await service.syncHubspot({ projectId: 'p1' });
    const changeId = firstDef(service).environments.sandbox.pendingChange!.id;

    const result = await service.applyChange({ projectId: 'p1', changeId, environment: 'sandbox' });
    expect(result.success).toBe(false);
    expect(result.error).toBe('name in use');
  });

  it('getDriveMeta refleja lastChangedAt tras una mutación', () => {
    const { service } = makeService({});
    expect(service.getDriveMeta({ projectId: 'p1' })).toEqual({
      lastWrittenAt: null,
      lastChangedAt: null,
    });
    service.upsertDraft({ projectId: 'p1', definition: draft });
    const meta = service.getDriveMeta({ projectId: 'p1' });
    expect(meta.lastChangedAt).toBe('2026-06-16T00:00:00.000Z');
    expect(meta.lastWrittenAt).toBeNull();
  });

  it('markDriveWritten fija lastWrittenAt sin tocar lastChangedAt', () => {
    const { service } = makeService({});
    service.upsertDraft({ projectId: 'p1', definition: draft });
    service.markDriveWritten({ projectId: 'p1' });
    const meta = service.getDriveMeta({ projectId: 'p1' });
    expect(meta.lastWrittenAt).toBe('2026-06-16T00:00:00.000Z');
    expect(meta.lastChangedAt).toBe('2026-06-16T00:00:00.000Z');
  });

  it('applyDriveState reemplaza las definiciones e iguala timestamps', () => {
    const { service } = makeService({});
    service.upsertDraft({ projectId: 'p1', definition: draft });
    service.applyDriveState(
      { projectId: 'p1' },
      {
        objects: [
          {
            id: 'obj-imported',
            name: 'imported',
            labels: { singular: 'Importado', plural: 'Importados' },
            primaryDisplayProperty: 'name',
            requiredProperties: ['name'],
            properties: [{ name: 'name', label: 'Nombre', type: 'string', fieldType: 'text' }],
            environments: { sandbox: { status: 'absent' }, production: { status: 'absent' } },
            createdAt: '2026-06-16T00:00:00.000Z',
            updatedAt: '2026-06-16T00:00:00.000Z',
          },
        ],
      },
    );
    const defs = service.listDefinitions({ projectId: 'p1' });
    expect(defs).toHaveLength(1);
    expect(defs[0]?.id).toBe('obj-imported');
    const meta = service.getDriveMeta({ projectId: 'p1' });
    expect(meta.lastWrittenAt).toBe('2026-06-16T00:00:00.000Z');
    expect(meta.lastChangedAt).toBe('2026-06-16T00:00:00.000Z');
  });

  it('syncHubspot no pisa un upsert concurrente durante el await (SPEC-0007 §25)', async () => {
    const store = createMemoryCustomObjectStore();
    let injected = false;
    const listSchemas = vi.fn(async () => {
      // Una única escritura concurrente (otra feature/MCP); sync reconcilia ambos entornos.
      if (!injected) {
        injected = true;
        service.upsertDraft({ projectId: 'p1', definition: { ...draft, name: 'gadget' } });
      }
      return [];
    });
    const service = createCustomObjectService({
      store,
      schemasApiFor: () => ({ listSchemas }) as unknown as SchemasApi,
      activeEnvironment: () => 'sandbox',
      newId: () => `id-${(counter += 1)}`,
      now: () => '2026-06-16T00:00:00.000Z',
    });
    service.upsertDraft({ projectId: 'p1', definition: draft });
    await service.syncHubspot({ projectId: 'p1' });
    const names = service
      .listDefinitions({ projectId: 'p1' })
      .map((d) => d.name)
      .sort();
    expect(names).toEqual(['gadget', 'machine']);
  });

  it('applyChange no pisa un upsert concurrente durante el await (SPEC-0007 §25)', async () => {
    const store = createMemoryCustomObjectStore();
    const createSchema = vi.fn(async () => {
      service.upsertDraft({ projectId: 'p1', definition: { ...draft, id: 'g1', name: 'gadget' } });
      return { status: 201, data: { objectTypeId: '2-9', fullyQualifiedName: 'p1_machine' } };
    });
    const service = createCustomObjectService({
      store,
      schemasApiFor: () =>
        ({ listSchemas: vi.fn(async () => []), createSchema }) as unknown as SchemasApi,
      activeEnvironment: () => 'sandbox',
      newId: () => `id-${(counter += 1)}`,
      now: () => '2026-06-16T00:00:00.000Z',
    });
    service.upsertDraft({ projectId: 'p1', definition: draft });
    await service.syncHubspot({ projectId: 'p1' });
    const machine = service.listDefinitions({ projectId: 'p1' }).find((d) => d.name === 'machine')!;
    const changeId = machine.environments.sandbox.pendingChange!.id;
    await service.applyChange({ projectId: 'p1', changeId, environment: 'sandbox' });
    const defs = service.listDefinitions({ projectId: 'p1' });
    expect(defs.map((d) => d.name).sort()).toEqual(['gadget', 'machine']);
    expect(defs.find((d) => d.name === 'machine')!.environments.sandbox.status).toBe('created');
  });

  it('§38: resuelve associatedObjects (objeto custom por name) al objectTypeId del entorno', async () => {
    const createSchema = vi.fn((_body: unknown, _environment: 'sandbox' | 'production') =>
      Promise.resolve({ status: 201, data: { objectTypeId: '2-new', fullyQualifiedName: 'p_x' } }),
    );
    const listSchemas = vi.fn((environment?: string) =>
      Promise.resolve(
        (environment === 'production'
          ? [{ objectTypeId: '2-ballenas-prod', name: 'ballenas' }]
          : [{ objectTypeId: '2-ballenas-sb', name: 'ballenas' }]) as never,
      ),
    );
    const { service } = makeService({ listSchemas, createSchema }, 'production');
    service.upsertDraft({
      projectId: 'p1',
      definition: { ...draft, name: 'cansinos', associatedObjects: ['contacts', 'ballenas'] },
    });
    await service.syncHubspot({ projectId: 'p1' });
    const changeId = firstDef(service).environments.production.pendingChange!.id;
    await service.applyChange({ projectId: 'p1', changeId, environment: 'production' });
    const body = createSchema.mock.calls[0]?.[0] as unknown as { associatedObjects: string[] };
    // «contacts» (estándar) intacto; «ballenas» resuelto al objectTypeId de producción.
    expect(body.associatedObjects).toEqual(['contacts', '2-ballenas-prod']);
  });
});
