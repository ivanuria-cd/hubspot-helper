import { describe, it, expect, vi, beforeEach } from 'vitest';
import { McpRegistry } from '../mcp/registry';
import { guidanceRegistry } from '../mcp/guidance';
import type { McpContext } from '../mcp/types';
import { createMcpService } from '../mcp/server';
import { createAuth } from '../mcp/auth';
import { createActiveContext, type ActiveContextEvent } from '../active-context';
import { createProjectsService, type ProjectsStorage } from '../projects';
import { registerContextTools, type ContextToolsDeps } from './mcp-tools';
import type { Project } from '@shared/types/project';
import type { HubSpotConfig } from '@shared/types/hubspot';

function project(id: string, name: string): Project {
  return {
    id,
    name,
    createdAt: '2026-12-01T00:00:00.000Z',
    lastOpenedAt: '2026-12-01T00:00:00.000Z',
    connectors: {},
  };
}

function envConfig(portalId: string) {
  return {
    portalId,
    portalName: `Portal ${portalId}`,
    tokenHash: 'h',
    connectedAt: '2026-12-01T00:00:00.000Z',
    lastVerifiedAt: '2026-12-01T00:00:00.000Z',
  };
}

function setup(configs: Record<string, HubSpotConfig> = {}) {
  guidanceRegistry.clear();
  let stored = [project('p1', 'Alfa'), project('p2', 'Beta'), project('p3', 'beta ')];
  const storage: ProjectsStorage = {
    get: () => stored,
    set: (next) => {
      stored = next;
    },
  };
  const projects = createProjectsService(storage);
  const activeContext = createActiveContext('p1');
  const events: ActiveContextEvent[] = [];
  activeContext.onChange((event) => events.push(event));
  const setEnvironment = vi.fn(
    (input: { projectId: string; environment: 'production' | 'sandbox' }) => {
      const config = configs[input.projectId];
      if (!config) return { success: false, error: 'sin config' };
      config.activeEnvironment = input.environment;
      return { success: true };
    },
  );
  const deps: ContextToolsDeps = {
    projects,
    hubspot: { getStatus: (id: string) => configs[id] ?? null, setEnvironment },
    activeContext,
    hasGuidance: (id) => id === 'p1',
  };
  const registry = new McpRegistry();
  registerContextTools(registry, deps);
  const call = (name: string, input: unknown): Promise<unknown> => {
    const tool = registry.get(name);
    if (!tool) throw new Error(`Tool no registrada: ${name}`);
    const ctx: McpContext = { projectId: activeContext.getProjectId(), sessionId: 's1' };
    return tool.handler(input, ctx);
  };
  return { registry, call, events, setEnvironment, activeContext, getStored: () => stored };
}

const bothEnvs = (): Record<string, HubSpotConfig> => ({
  p1: {
    activeEnvironment: 'sandbox',
    apiVersion: 'v3',
    environments: { sandbox: envConfig('111'), production: envConfig('222') },
  },
});

describe('registerContextTools (SPEC-0018 §4.3)', () => {
  beforeEach(() => guidanceRegistry.clear());

  it('registra las 4 tools y solo hubspot_set_environment lleva gate', () => {
    const { registry } = setup();
    expect(registry.size).toBe(4);
    expect(registry.get('hubspot_set_environment')?.requiresGuidance).toBe(true);
    for (const name of ['projects_list', 'projects_set_active', 'hubspot_get_environment']) {
      expect(registry.get(name)?.requiresGuidance, name).toBeFalsy();
    }
    expect(guidanceRegistry.getAll().map((s) => s.featureKey)).toContain('context');
  });

  describe('projects_list', () => {
    it('marca el activo e incluye los entornos configurados', async () => {
      const { call } = setup(bothEnvs());
      const result = (await call('projects_list', {})) as {
        activeProjectId: string;
        projects: Array<{ id: string; active: boolean; hubspot: { environments: unknown[] } }>;
      };
      expect(result.activeProjectId).toBe('p1');
      expect(result.projects.find((p) => p.id === 'p1')?.active).toBe(true);
      expect(result.projects.find((p) => p.id === 'p2')?.active).toBe(false);
      expect(result.projects.find((p) => p.id === 'p1')?.hubspot.environments).toHaveLength(2);
      expect(result.projects.find((p) => p.id === 'p2')?.hubspot.environments).toHaveLength(0);
    });
  });

  describe('projects_set_active', () => {
    it('cambia por id, persiste lastOpenedAt y emite evento mcp', async () => {
      const { call, events, activeContext, getStored } = setup();
      const result = (await call('projects_set_active', { projectId: 'p2' })) as {
        changed: boolean;
        guidanceAcknowledged: boolean;
      };
      expect(result.changed).toBe(true);
      expect(result.guidanceAcknowledged).toBe(false);
      expect(activeContext.getProjectId()).toBe('p2');
      expect(getStored().find((p) => p.id === 'p2')?.lastOpenedAt).not.toBe(
        '2026-12-01T00:00:00.000Z',
      );
      expect(events).toEqual([
        { kind: 'project', projectId: 'p2', projectName: 'Beta', origin: 'mcp' },
      ]);
    });

    it('cambia por nombre sin distinguir mayúsculas', async () => {
      const { call, activeContext } = setup();
      await call('projects_set_active', { projectId: 'p2' });
      await call('projects_set_active', { name: 'ALFA' });
      expect(activeContext.getProjectId()).toBe('p1');
    });

    it('rechaza un nombre ambiguo con candidatos', async () => {
      const { call } = setup();
      await expect(call('projects_set_active', { name: 'beta' })).rejects.toThrow(/ambiguo/);
    });

    it('rechaza un proyecto inexistente', async () => {
      const { call } = setup();
      await expect(call('projects_set_active', { projectId: 'nope' })).rejects.toThrow(
        /no encontrado/,
      );
    });

    it('exige exactamente uno de projectId o name', async () => {
      const { call } = setup();
      await expect(call('projects_set_active', {})).rejects.toThrow(/exactamente uno/);
      await expect(call('projects_set_active', { projectId: 'p2', name: 'Beta' })).rejects.toThrow(
        /exactamente uno/,
      );
    });

    it('con el mismo proyecto no persiste cambios pero avisa a la UI', async () => {
      const { call, events, getStored } = setup();
      const result = (await call('projects_set_active', { projectId: 'p1' })) as {
        changed: boolean;
        guidanceAcknowledged: boolean;
      };
      expect(result.changed).toBe(false);
      expect(result.guidanceAcknowledged).toBe(true);
      expect(getStored().find((p) => p.id === 'p1')?.lastOpenedAt).toBe('2026-12-01T00:00:00.000Z');
      expect(events).toHaveLength(1);
    });
  });

  describe('integración con el servicio MCP', () => {
    function serviceFor(registry: McpRegistry, activeContext: { getProjectId(): string }) {
      return createMcpService({
        registry,
        auth: createAuth({ getToken: () => 'a'.repeat(64), setToken: () => undefined }),
        config: {
          isEnabled: () => false,
          setEnabled: () => undefined,
          getPort: () => 0,
          setPort: () => undefined,
        },
        contextProvider: () => ({ projectId: activeContext.getProjectId() }),
        serverInfo: { name: 'revops-test', version: '0.0.0' },
      });
    }

    it('tras projects_set_active las tools ven el proyecto nuevo', async () => {
      const { registry, activeContext } = setup(bothEnvs());
      const service = serviceFor(registry, activeContext);
      await service.callTool('projects_set_active', { projectId: 'p2' }, 's1');
      const list = (await service.callTool('projects_list', {}, 's1')) as {
        activeProjectId: string;
      };
      expect(list.activeProjectId).toBe('p2');
    });

    it('hubspot_set_environment queda bloqueado sin acuse de guía', async () => {
      const { registry, activeContext, setEnvironment } = setup(bothEnvs());
      const service = serviceFor(registry, activeContext);
      const result = (await service.callTool(
        'hubspot_set_environment',
        { environment: 'production', confirmProduction: true },
        's1',
      )) as { blocked: boolean; reason: string };
      expect(result).toMatchObject({ blocked: true, reason: 'guidance-required' });
      expect(setEnvironment).not.toHaveBeenCalled();
    });
  });

  describe('hubspot_get_environment', () => {
    it('devuelve el entorno activo y los configurados', async () => {
      const { call } = setup(bothEnvs());
      expect(await call('hubspot_get_environment', {})).toEqual({
        projectId: 'p1',
        activeEnvironment: 'sandbox',
        environments: [
          { environment: 'production', portalId: '222', portalName: 'Portal 222' },
          { environment: 'sandbox', portalId: '111', portalName: 'Portal 111' },
        ],
      });
    });
  });

  describe('hubspot_set_environment', () => {
    it('falla sin configuración de HubSpot', async () => {
      const { call } = setup();
      await expect(call('hubspot_set_environment', { environment: 'sandbox' })).rejects.toThrow(
        /configuración de HubSpot/,
      );
    });

    it('falla si el entorno destino no tiene token', async () => {
      const configs = bothEnvs();
      delete configs.p1.environments.production;
      const { call, setEnvironment } = setup(configs);
      await expect(
        call('hubspot_set_environment', { environment: 'production', confirmProduction: true }),
      ).rejects.toThrow(/Sin token/);
      expect(setEnvironment).not.toHaveBeenCalled();
    });

    it('bloquea el paso a producción sin confirmProduction y no cambia nada', async () => {
      const { call, setEnvironment, events } = setup(bothEnvs());
      const result = (await call('hubspot_set_environment', { environment: 'production' })) as {
        blocked: boolean;
        reason: string;
      };
      expect(result.blocked).toBe(true);
      expect(result.reason).toBe('production-confirmation-required');
      expect(setEnvironment).not.toHaveBeenCalled();
      expect(events).toHaveLength(0);
    });

    it('cambia a producción con confirmProduction y emite evento', async () => {
      const { call, events } = setup(bothEnvs());
      const result = (await call('hubspot_set_environment', {
        environment: 'production',
        confirmProduction: true,
      })) as { changed: boolean; previous: string; portalId: string };
      expect(result).toMatchObject({ changed: true, previous: 'sandbox', portalId: '222' });
      expect(events).toEqual([
        { kind: 'environment', projectId: 'p1', environment: 'production', origin: 'mcp' },
      ]);
    });

    it('cambia a sandbox sin confirmación', async () => {
      const configs = bothEnvs();
      configs.p1.activeEnvironment = 'production';
      const { call, setEnvironment } = setup(configs);
      const result = (await call('hubspot_set_environment', { environment: 'sandbox' })) as {
        changed: boolean;
      };
      expect(result.changed).toBe(true);
      expect(setEnvironment).toHaveBeenCalledWith({ projectId: 'p1', environment: 'sandbox' });
    });

    it('no hace nada si ya es el entorno activo', async () => {
      const { call, setEnvironment, events } = setup(bothEnvs());
      const result = (await call('hubspot_set_environment', { environment: 'sandbox' })) as {
        changed: boolean;
      };
      expect(result.changed).toBe(false);
      expect(setEnvironment).not.toHaveBeenCalled();
      expect(events).toHaveLength(0);
    });
  });
});
