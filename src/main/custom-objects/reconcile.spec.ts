import { describe, it, expect } from 'vitest';
import { reconcileEnvironment, summarize } from './reconcile';
import type { ChangeFactoryDeps } from './changes';
import { emptyEnvironments, type CustomObjectDefinition } from '@shared/types/custom-objects';
import type { RemoteSchema } from '../connectors/hubspot/schemas';

let counter = 0;
const deps: ChangeFactoryDeps = {
  newId: () => `id-${(counter += 1)}`,
  now: () => '2026-06-16T00:00:00.000Z',
};

function def(over: Partial<CustomObjectDefinition> = {}): CustomObjectDefinition {
  return {
    id: 'o1',
    name: 'machine',
    labels: { singular: 'Máquina', plural: 'Máquinas' },
    primaryDisplayProperty: 'model',
    requiredProperties: ['model'],
    secondaryDisplayProperties: [],
    searchableProperties: [],
    properties: [{ name: 'model', label: 'Modelo', type: 'string', fieldType: 'text' }],
    environments: emptyEnvironments(),
    createdAt: deps.now(),
    updatedAt: deps.now(),
    ...over,
  };
}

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

describe('reconcileEnvironment', () => {
  it('ausente en el portal -> status absent + pendingChange create', () => {
    const [result] = reconcileEnvironment([def()], [], 'production', deps);
    expect(result?.environments.production.status).toBe('absent');
    expect(result?.environments.production.pendingChange?.operation).toBe('create');
    expect(summarize([result!])).toEqual({ created: 0, divergent: 0, draft: 1 });
  });

  it('presente y coincidente -> created y guarda objectTypeId del entorno', () => {
    const [result] = reconcileEnvironment([def()], [remote()], 'sandbox', deps);
    expect(result?.environments.sandbox.status).toBe('created');
    expect(result?.environments.sandbox.objectTypeId).toBe('2-1');
    expect(result?.environments.sandbox.pendingChange).toBeUndefined();
  });

  it('presente pero distinto -> divergent + update_schema', () => {
    const [result] = reconcileEnvironment(
      [def({ labels: { singular: 'Equipo', plural: 'Equipos' } })],
      [remote()],
      'production',
      deps,
    );
    expect(result?.environments.production.status).toBe('divergent');
    expect(result?.environments.production.pendingChange?.operation).toBe('update_schema');
  });

  it('identifica por name y actualiza el objectTypeId del entorno', () => {
    const local = def({
      environments: {
        sandbox: { status: 'absent' },
        production: { status: 'created', objectTypeId: '2-999' },
      },
    });
    const [result] = reconcileEnvironment(
      [local],
      [remote({ objectTypeId: '2-1' })],
      'production',
      deps,
    );
    expect(result?.environments.production.status).toBe('created');
    expect(result?.environments.production.objectTypeId).toBe('2-1');
  });

  it('reconciliar un entorno no pisa el estado del otro', () => {
    const local = def({
      environments: {
        sandbox: { status: 'created', objectTypeId: '2-s' },
        production: { status: 'absent' },
      },
    });
    const [result] = reconcileEnvironment([local], [], 'production', deps);
    expect(result?.environments.sandbox.status).toBe('created');
    expect(result?.environments.sandbox.objectTypeId).toBe('2-s');
    expect(result?.environments.production.status).toBe('absent');
  });

  it('un segundo reconcile conserva el id del create pendiente (SPEC-0007 §34)', () => {
    const [first] = reconcileEnvironment([def()], [], 'sandbox', deps);
    const firstId = first!.environments.sandbox.pendingChange!.id;
    const [second] = reconcileEnvironment([first!], [], 'sandbox', deps);
    expect(second!.environments.sandbox.pendingChange!.id).toBe(firstId);
  });
});
