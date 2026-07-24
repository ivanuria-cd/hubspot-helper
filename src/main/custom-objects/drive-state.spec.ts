import { describe, it, expect } from 'vitest';
import {
  CUSTOM_OBJECTS_STATE_SCHEMA_VERSION,
  parseCustomObjectsState,
  serializeCustomObjectsState,
  type CustomObjectsDriveState,
} from './drive-state';

const sample: CustomObjectsDriveState = {
  objects: [
    {
      id: 'obj1',
      name: 'machine',
      labels: { singular: 'Máquina', plural: 'Máquinas' },
      primaryDisplayProperty: 'model',
      requiredProperties: ['model'],
      properties: [{ name: 'model', label: 'Modelo', type: 'string', fieldType: 'text' }],
      environments: { sandbox: { status: 'absent' }, production: { status: 'absent' } },
      createdAt: '2026-06-16T00:00:00.000Z',
      updatedAt: '2026-06-16T00:00:00.000Z',
    },
  ],
};

describe('drive-state (objetos custom)', () => {
  it('round-trip serializa y parsea sin pérdida (v2)', () => {
    const parsed = parseCustomObjectsState(serializeCustomObjectsState(sample));
    const { schemaVersion, ...state } = parsed;
    expect(schemaVersion).toBe(CUSTOM_OBJECTS_STATE_SCHEMA_VERSION);
    expect(state).toEqual(sample);
  });

  it('migra un documento v1 (status/objectTypeId globales) a estado por entorno', () => {
    const v1 = JSON.stringify({
      schema_version: 1,
      objects: [
        {
          id: 'o1',
          name: 'machine',
          labels: { singular: 'Máquina', plural: 'Máquinas' },
          primaryDisplayProperty: 'model',
          requiredProperties: ['model'],
          properties: [{ name: 'model', label: 'Modelo', type: 'string', fieldType: 'text' }],
          objectTypeId: { sandbox: '2-7' },
          status: 'created',
          pendingChanges: [],
          createdAt: '2026-06-16T00:00:00.000Z',
          updatedAt: '2026-06-16T00:00:00.000Z',
        },
      ],
    });
    const parsed = parseCustomObjectsState(v1);
    const environments = parsed.objects[0]!.environments;
    expect(environments.sandbox.status).toBe('created');
    expect(environments.sandbox.objectTypeId).toBe('2-7');
    expect(environments.production.status).toBe('absent');
  });

  it('lanza si schema_version es mayor que el soportado', () => {
    const content = JSON.stringify({
      schema_version: CUSTOM_OBJECTS_STATE_SCHEMA_VERSION + 1,
      objects: [],
    });
    expect(() => parseCustomObjectsState(content)).toThrow(
      'El documento es de una versión más nueva que la app.',
    );
  });

  it('lanza si schema_version no es número', () => {
    expect(() => parseCustomObjectsState(JSON.stringify({ objects: [] }))).toThrow();
  });
});
