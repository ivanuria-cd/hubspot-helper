import { describe, it, expect, vi } from 'vitest';
import { createFormService } from './service';
import { createMemoryFormsStore } from './store';
import type { FormsApi } from '../connectors/hubspot/forms';
import type { HubSpotForm } from '@shared/types/forms';
import type { DataOrigin, PropertyEntry } from '@shared/types/properties';

const origins: DataOrigin[] = [
  { id: 'o1', name: 'Origen 1', type: 'integration', createdAt: '2026-06-16T00:00:00Z' },
];

function form(id: string, names: string[]): HubSpotForm {
  return {
    id,
    name: `Form ${id}`,
    formType: 'hubspot',
    archived: false,
    updatedAt: '',
    objectTypes: ['contacts'],
    fieldNames: names,
    fieldGroups: [
      {
        fields: names.map((name) => ({
          objectTypeId: '0-1',
          name,
          label: name,
          fieldType: 'single_line_text',
          required: false,
          hidden: false,
        })),
      },
    ],
  };
}

const entries: PropertyEntry[] = [
  {
    id: 'e1',
    objectType: 'contacts',
    name: 'Email',
    hubspotProperty: { mode: 'existing', hubspotName: 'email' },
    sources: [{ id: 's1', originId: 'o1', sourceField: 'mail', definition: { kind: 'text' } }],
    hubspotStatus: 'exists',
  },
  {
    id: 'e2',
    objectType: 'contacts',
    name: 'Nombre',
    hubspotProperty: { mode: 'existing', hubspotName: 'firstname' },
    sources: [{ id: 's2', originId: 'o1', sourceField: 'name', definition: { kind: 'text' } }],
    hubspotStatus: 'exists',
  },
];

function makeService(apiOverrides: Partial<FormsApi> = {}, seedForms: HubSpotForm[] = []) {
  const store = createMemoryFormsStore();
  if (seedForms.length) store.set('p1', { forms: seedForms, links: [], changes: [], mappings: [] });
  let counter = 0;
  const api: FormsApi = {
    listForms: vi.fn(() => Promise.resolve([])),
    getForm: vi.fn(() => Promise.resolve(form('x', []))),
    createForm: vi.fn(() => Promise.resolve({ status: 201, data: { id: 'new-form' } })),
    patchForm: vi.fn(() => Promise.resolve({ status: 200, data: {} })),
    getConsentTemplate: vi.fn(() => Promise.resolve(null)),
    listLegacyForms: vi.fn(() => Promise.resolve([])),
    ...apiOverrides,
  };
  const service = createFormService({
    store,
    formsApiFor: () => api,
    subscriptionsApiFor: () => ({ listDefinitions: vi.fn(() => Promise.resolve([])) }),
    entriesFor: () => entries,
    originsFor: () => origins,
    activeEnvironment: () => 'sandbox',
    schemasApiFor: () => ({ listSchemas: vi.fn(() => Promise.resolve([])) }) as never,
    propertiesApiFor: () =>
      ({ listProperties: vi.fn(() => Promise.reject(new Error('n/a'))) }) as never,
    newId: () => `id-${++counter}`,
    now: () => '2026-06-16T00:00:00Z',
  });
  return { service, store, api };
}

describe('FormService', () => {
  it('syncHubspot importa formularios nuevos y cuenta actualizados', async () => {
    const { service } = makeService({
      listForms: vi.fn(() => Promise.resolve([form('f1', ['email']), form('f2', [])])),
    });
    const first = await service.syncHubspot({ projectId: 'p1' });
    expect(first).toEqual({ imported: 2, updated: 0 });
    const second = await service.syncHubspot({ projectId: 'p1' });
    expect(second).toEqual({ imported: 0, updated: 2 });
    expect(service.listForms({ projectId: 'p1' })).toHaveLength(2);
  });

  it('upsertLink crea y luego coverage reporta faltantes del origen', () => {
    const { service } = makeService({}, [form('f1', ['email'])]);
    service.upsertLink({
      projectId: 'p1',
      link: { formId: 'f1', originIds: ['o1'], objectType: 'contacts' },
    });
    const reports = service.coverage({ projectId: 'p1', formId: 'f1' });
    expect(reports).toHaveLength(1);
    expect(reports[0]?.missing).toBe(1); // falta firstname
    expect(reports[0]?.present).toBe(1); // email presente
  });

  it('§29: upsertLink rechaza originIds inexistentes (mismo assert que createDefinition)', () => {
    const { service } = makeService({}, [form('f1', ['email'])]);
    expect(() =>
      service.upsertLink({
        projectId: 'p1',
        link: { formId: 'f1', originIds: ['no-existe'], objectType: 'contacts' },
      }),
    ).toThrow('Origen(es) inexistente(s): no-existe');
  });

  it('addMissingFields genera un cambio add_fields con el campo que falta', () => {
    const { service } = makeService({}, [form('f1', ['email'])]);
    service.upsertLink({
      projectId: 'p1',
      link: { formId: 'f1', originIds: ['o1'], objectType: 'contacts' },
    });
    const change = service.addMissingFields({ projectId: 'p1', formId: 'f1', originId: 'o1' });
    expect(change.operation).toBe('add_fields');
    expect(change.formId).toBe('f1');
    expect(service.listPendingChanges('p1')).toHaveLength(1);
  });

  it('applyChange create_form crea el form en HubSpot y un FormOriginLink, y marca el entorno', async () => {
    const { service, api } = makeService();
    const change = service.createDefinition({
      projectId: 'p1',
      definition: {
        name: 'Newsletter',
        originIds: ['o1'],
        objectType: 'contacts',
        fields: [
          {
            hubspotName: 'email',
            label: 'Email',
            fieldType: 'email',
            required: true,
            hidden: false,
          },
        ],
      },
    });
    const result = await service.applyChange({
      projectId: 'p1',
      changeId: change.id,
      environment: 'sandbox',
    });
    expect(api.createForm).toHaveBeenCalled();
    expect(result).toEqual({ success: true, formId: 'new-form' });
    const links = service.listLinks({ projectId: 'p1' });
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      formId: 'new-form',
      originIds: ['o1'],
      objectType: 'contacts',
    });
    const applied = service.listPendingChanges('p1').find((c) => c.id === change.id);
    expect(applied?.appliedToSandbox).toBe(true);
    expect(applied?.appliedToProduction).toBe(false);
  });

  it('applyChange propaga el error de HubSpot sin marcar el cambio', async () => {
    const { service } = makeService({
      createForm: vi.fn(() =>
        Promise.reject({ response: { data: { message: 'Falta el scope forms' } } }),
      ),
    });
    const change = service.createDefinition({
      projectId: 'p1',
      definition: { name: 'X', originIds: [], objectType: 'contacts', fields: [] },
    });
    const result = await service.applyChange({
      projectId: 'p1',
      changeId: change.id,
      environment: 'production',
    });
    expect(result.success).toBe(false);
    expect(result.error).toBe('Falta el scope forms');
    expect(service.listPendingChanges('p1')[0]?.appliedToProduction).toBe(false);
  });

  it('createDefinition rechaza originId inexistente (§22)', () => {
    const { service } = makeService();
    expect(() =>
      service.createDefinition({
        projectId: 'p1',
        definition: { name: 'X', originIds: ['no-existe'], objectType: 'contacts', fields: [] },
      }),
    ).toThrow(/no-existe/);
    expect(service.listPendingChanges('p1')).toHaveLength(0);
  });

  it('updateDefinition genera update_form conservando raw y con validation en email (§21)', () => {
    const base = form('f1', ['email']);
    base.raw = {
      id: 'f1',
      name: 'Form f1',
      formType: 'hubspot',
      configuration: { language: 'es', recaptchaEnabled: true },
      displayOptions: { submitButtonText: 'Enviar', theme: 'default_style' },
      legalConsentOptions: { type: 'none' },
      fieldGroups: base.fieldGroups,
    };
    const { service } = makeService({}, [base]);
    const change = service.updateDefinition({
      projectId: 'p1',
      formId: 'f1',
      edits: {
        name: 'Form renombrado',
        fields: [
          { name: 'email', label: 'Correo', fieldType: 'email', required: true, hidden: false },
        ],
        displayOptions: { submitButtonText: 'Suscribirme' },
      },
    });
    expect(change.operation).toBe('update_form');
    expect(change.formId).toBe('f1');
    const payload = change.payload as {
      name: string;
      configuration: { recaptchaEnabled?: boolean };
      displayOptions: { submitButtonText?: string; theme?: string };
      fieldGroups: Array<{
        fields: Array<{ name: string; validation?: { useDefaultBlockList: boolean } }>;
      }>;
    };
    expect(payload.name).toBe('Form renombrado');
    // se conserva lo que no se editó del raw
    expect(payload.configuration.recaptchaEnabled).toBe(true);
    expect(payload.displayOptions.theme).toBe('default_style');
    // se sobreescribe lo editado
    expect(payload.displayOptions.submitButtonText).toBe('Suscribirme');
    // el email lleva validation (§20)
    expect(payload.fieldGroups[0]?.fields[0]?.validation).toEqual({
      blockedEmailDomains: [],
      useDefaultBlockList: false,
    });
    expect(service.listPendingChanges('p1')).toHaveLength(1);
  });

  it('updatePendingChange edita un create_form y fija orígenes validados (§23)', () => {
    const { service } = makeService();
    const change = service.createDefinition({
      projectId: 'p1',
      definition: {
        name: 'Aficiones',
        originIds: [],
        objectType: 'contacts',
        fields: [
          {
            hubspotName: 'email',
            label: 'Email',
            fieldType: 'email',
            required: false,
            hidden: false,
          },
        ],
      },
    });
    const edited = service.updatePendingChange({
      projectId: 'p1',
      changeId: change.id,
      edits: {
        name: 'Aficiones v2',
        fields: [
          { name: 'email', label: 'Correo', fieldType: 'email', required: true, hidden: false },
          {
            name: 'firstname',
            label: 'Nombre',
            fieldType: 'single_line_text',
            required: false,
            hidden: false,
          },
        ],
      },
      originIds: ['o1'],
    });
    expect(edited.id).toBe(change.id);
    expect(edited.operation).toBe('create_form');
    expect(edited.createContext?.originIds).toEqual(['o1']);
    const payload = edited.payload as {
      name: string;
      fieldGroups: Array<{ fields: Array<{ name: string }> }>;
    };
    expect(payload.name).toBe('Aficiones v2');
    expect(payload.fieldGroups[0]?.fields.map((f) => f.name)).toEqual(['email', 'firstname']);
    // sigue habiendo un único cambio (se edita in situ)
    expect(service.listPendingChanges('p1')).toHaveLength(1);
  });

  it('updatePendingChange rechaza orígenes inexistentes y cambios ya aplicados (§23)', async () => {
    const { service } = makeService();
    const change = service.createDefinition({
      projectId: 'p1',
      definition: { name: 'X', originIds: [], objectType: 'contacts', fields: [] },
    });
    expect(() =>
      service.updatePendingChange({
        projectId: 'p1',
        changeId: change.id,
        edits: {},
        originIds: ['fantasma'],
      }),
    ).toThrow(/fantasma/);
    // tras aplicar, ya no se puede editar
    await service.applyChange({ projectId: 'p1', changeId: change.id, environment: 'sandbox' });
    expect(() =>
      service.updatePendingChange({ projectId: 'p1', changeId: change.id, edits: { name: 'Y' } }),
    ).toThrow(/aplicado/);
  });

  it('applyChange exige privacyText/checkboxes en consentimiento != none y avisa si no hay plantilla (§24)', async () => {
    const { service } = makeService();
    const change = service.createDefinition({
      projectId: 'p1',
      definition: { name: 'C', originIds: [], objectType: 'contacts', fields: [] },
    });
    service.updatePendingChange({
      projectId: 'p1',
      changeId: change.id,
      edits: { legalConsentOptions: { type: 'explicit_consent_to_process' } },
    });
    const result = await service.applyChange({
      projectId: 'p1',
      changeId: change.id,
      environment: 'sandbox',
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/privacyText|consentimiento/i);
  });

  it('applyChange completa el consentimiento desde una plantilla del portal (§24)', async () => {
    const { service } = makeService({
      getConsentTemplate: vi.fn(() =>
        Promise.resolve({
          type: 'explicit_consent_to_process',
          privacyText: 'Política',
          communicationsCheckboxes: [{ subscriptionTypeId: 1, label: 'News', required: false }],
        }),
      ),
    });
    const change = service.createDefinition({
      projectId: 'p1',
      definition: { name: 'C', originIds: [], objectType: 'contacts', fields: [] },
    });
    service.updatePendingChange({
      projectId: 'p1',
      changeId: change.id,
      edits: { legalConsentOptions: { type: 'explicit_consent_to_process' } },
    });
    const result = await service.applyChange({
      projectId: 'p1',
      changeId: change.id,
      environment: 'sandbox',
    });
    expect(result.success).toBe(true);
  });

  it('discardChange elimina el cambio pendiente', () => {
    const { service } = makeService();
    const change = service.createDefinition({
      projectId: 'p1',
      definition: { name: 'X', originIds: [], objectType: 'contacts', fields: [] },
    });
    service.discardChange({ projectId: 'p1', changeId: change.id });
    expect(service.listPendingChanges('p1')).toHaveLength(0);
  });

  it('getDriveMeta refleja lastChangedAt tras una mutación y lastWrittenAt tras escribir', () => {
    const { service } = makeService();
    expect(service.getDriveMeta({ projectId: 'p1' })).toEqual({
      lastWrittenAt: null,
      lastChangedAt: null,
    });
    service.createDefinition({
      projectId: 'p1',
      definition: { name: 'X', originIds: [], objectType: 'contacts', fields: [] },
    });
    expect(service.getDriveMeta({ projectId: 'p1' })).toEqual({
      lastWrittenAt: null,
      lastChangedAt: '2026-06-16T00:00:00Z',
    });
    service.markDriveWritten({ projectId: 'p1' });
    expect(service.getDriveMeta({ projectId: 'p1' })).toEqual({
      lastWrittenAt: '2026-06-16T00:00:00Z',
      lastChangedAt: '2026-06-16T00:00:00Z',
    });
  });

  it('applyDriveState reemplaza forms y links e iguala los timestamps', () => {
    const { service } = makeService();
    service.applyDriveState(
      { projectId: 'p1' },
      {
        forms: [form('f1', ['email'])],
        links: [
          { id: 'l1', formId: 'f1', originIds: ['o1'], objectType: 'contacts', createdAt: '' },
        ],
        mappings: [],
      },
    );
    expect(service.listForms({ projectId: 'p1' })).toHaveLength(1);
    expect(service.listLinks({ projectId: 'p1' })).toHaveLength(1);
    const meta = service.getDriveMeta({ projectId: 'p1' });
    expect(meta.lastWrittenAt).toBe('2026-06-16T00:00:00Z');
    expect(meta.lastChangedAt).toBe(meta.lastWrittenAt);
  });

  it('§41: create puebla los ids por entorno en el diccionario', async () => {
    const { service } = makeService({
      createForm: vi.fn((_payload: unknown, environment: 'sandbox' | 'production') =>
        Promise.resolve({ status: 201, data: { id: environment === 'sandbox' ? 'sb-1' : 'pr-1' } }),
      ),
    });
    const change = service.createDefinition({
      projectId: 'p1',
      definition: {
        name: 'Newsletter',
        originIds: ['o1'],
        objectType: 'contacts',
        fields: [
          {
            hubspotName: 'email',
            label: 'Email',
            fieldType: 'email',
            required: true,
            hidden: false,
          },
        ],
      },
    });
    await service.applyChange({ projectId: 'p1', changeId: change.id, environment: 'sandbox' });
    await service.applyChange({ projectId: 'p1', changeId: change.id, environment: 'production' });
    const mapping = service.listMappings('p1').find((m) => m.key === change.localFormId);
    expect(mapping?.ids).toEqual({ sandbox: 'sb-1', production: 'pr-1' });
  });

  it('§41: update en un entorno sin id en el diccionario da error claro', async () => {
    const { service } = makeService({}, [form('f1', ['email'])]);
    const change = service.updateDefinition({
      projectId: 'p1',
      formId: 'f1',
      edits: { name: 'Nuevo' },
    });
    const result = await service.applyChange({
      projectId: 'p1',
      changeId: change.id,
      environment: 'production',
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('production');
  });

  it('§41: update aplica sobre el id del entorno destino del diccionario', async () => {
    const patchForm = vi.fn(() => Promise.resolve({ status: 200, data: {} }));
    const { service } = makeService({ patchForm }, [form('f1', ['email'])]);
    service.applyDriveState(
      { projectId: 'p1' },
      {
        forms: [form('f1', ['email'])],
        links: [],
        mappings: [{ key: 'k1', name: 'Form f1', ids: { sandbox: 'f1', production: 'f1-prod' } }],
      },
    );
    const change = service.updateDefinition({
      projectId: 'p1',
      formId: 'f1',
      edits: { name: 'Nuevo' },
    });
    const result = await service.applyChange({
      projectId: 'p1',
      changeId: change.id,
      environment: 'production',
    });
    expect(result.success).toBe(true);
    expect(patchForm).toHaveBeenCalledWith('f1-prod', expect.anything(), 'production');
  });

  it('§42: resuelve el objectTypeId de campos sobre objeto custom al aplicar', async () => {
    let n = 0;
    const createForm = vi.fn((_payload: unknown, _environment: string) =>
      Promise.resolve({ status: 201, data: { id: 'new-form' } }),
    );
    const api: FormsApi = {
      listForms: vi.fn(() => Promise.resolve([])),
      getForm: vi.fn(() => Promise.resolve(form('x', []))),
      createForm,
      patchForm: vi.fn(() => Promise.resolve({ status: 200, data: {} })),
      getConsentTemplate: vi.fn(() => Promise.resolve(null)),
      listLegacyForms: vi.fn(() => Promise.resolve([])),
    };
    const service = createFormService({
      store: createMemoryFormsStore(),
      formsApiFor: () => api,
      subscriptionsApiFor: () => ({ listDefinitions: vi.fn(() => Promise.resolve([])) }),
      entriesFor: () => entries,
      originsFor: () => origins,
      activeEnvironment: () => 'production',
      schemasApiFor: () =>
        ({
          listSchemas: vi.fn(() => Promise.resolve([{ objectTypeId: '2-prod', name: 'ballenas' }])),
        }) as never,
      propertiesApiFor: () =>
        ({ listProperties: vi.fn(() => Promise.reject(new Error('n/a'))) }) as never,
      newId: () => `id-${(n += 1)}`,
      now: () => '2026-06-16T00:00:00Z',
    });
    const change = service.createDefinition({
      projectId: 'p1',
      definition: {
        name: 'F',
        originIds: [],
        objectType: 'ballenas', // objeto custom referenciado por name
        fields: [
          {
            hubspotName: 'peso',
            label: 'Peso',
            fieldType: 'number',
            required: false,
            hidden: false,
          },
        ],
      },
    });
    await service.applyChange({ projectId: 'p1', changeId: change.id, environment: 'production' });
    const payload = createForm.mock.calls[0]?.[0] as unknown as {
      fieldGroups: Array<{ fields: Array<{ objectTypeId: string }> }>;
    };
    expect(payload.fieldGroups[0]!.fields[0]!.objectTypeId).toBe('2-prod');
  });

  it('§43: no aplica si faltan propiedades en el entorno destino y las lista', async () => {
    let n = 0;
    const createForm = vi.fn((_payload: unknown, _environment: string) =>
      Promise.resolve({ status: 201, data: { id: 'new-form' } }),
    );
    const api: FormsApi = {
      listForms: vi.fn(() => Promise.resolve([])),
      getForm: vi.fn(() => Promise.resolve(form('x', []))),
      createForm,
      patchForm: vi.fn(() => Promise.resolve({ status: 200, data: {} })),
      getConsentTemplate: vi.fn(() => Promise.resolve(null)),
      listLegacyForms: vi.fn(() => Promise.resolve([])),
    };
    const service = createFormService({
      store: createMemoryFormsStore(),
      formsApiFor: () => api,
      subscriptionsApiFor: () => ({ listDefinitions: vi.fn(() => Promise.resolve([])) }),
      entriesFor: () => entries,
      originsFor: () => origins,
      activeEnvironment: () => 'sandbox',
      schemasApiFor: () => ({ listSchemas: vi.fn(() => Promise.resolve([])) }) as never,
      // El portal solo tiene `email`; `hobby` no existe.
      propertiesApiFor: () =>
        ({
          listProperties: vi.fn(() => Promise.resolve([{ name: 'email' }])),
        }) as never,
      newId: () => `id-${(n += 1)}`,
      now: () => '2026-06-16T00:00:00Z',
    });
    const change = service.createDefinition({
      projectId: 'p1',
      definition: {
        name: 'F',
        originIds: [],
        objectType: 'contacts',
        fields: [
          {
            hubspotName: 'email',
            label: 'Email',
            fieldType: 'email',
            required: false,
            hidden: false,
          },
          {
            hubspotName: 'hobby',
            label: 'Hobby',
            fieldType: 'dropdown',
            required: false,
            hidden: false,
          },
        ],
      },
    });
    const result = await service.applyChange({
      projectId: 'p1',
      changeId: change.id,
      environment: 'sandbox',
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('hobby');
    expect(createForm).not.toHaveBeenCalled();
  });
});
