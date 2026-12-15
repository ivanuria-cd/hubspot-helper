/**
 * Tools MCP de contexto activo (SPEC-0018 §4.3): listar y cambiar el proyecto activo y el
 * entorno de HubSpot del proyecto activo. El contexto es global al proceso (afecta a la UI).
 */
import type { McpRegistry } from '../mcp/registry';
import { guidanceRegistry } from '../mcp/guidance';
import type { ActiveContext } from '../active-context';
import type { ProjectsService } from '../projects';
import type { HubSpotConnector } from '../connectors/hubspot';
import type { Project } from '@shared/types/project';
import type { HubSpotConfig, HubSpotEnvironment } from '@shared/types/hubspot';

const ENVIRONMENTS: HubSpotEnvironment[] = ['production', 'sandbox'];

export interface EnvSummary {
  environment: HubSpotEnvironment;
  portalId: string;
  portalName: string;
}

export interface ProjectSummary {
  id: string;
  name: string;
  description?: string;
  lastOpenedAt: string;
  active: boolean;
  hubspot: { activeEnvironment: HubSpotEnvironment | null; environments: EnvSummary[] };
}

export interface ProductionConfirmationRequired {
  blocked: true;
  reason: 'production-confirmation-required';
  message: string;
  next: 'hubspot_set_environment';
}

export interface ContextToolsDeps {
  projects: Pick<ProjectsService, 'list' | 'setActive'>;
  hubspot: Pick<HubSpotConnector, 'getStatus' | 'setEnvironment'>;
  activeContext: ActiveContext;
  hasGuidance: (projectId: string) => boolean;
}

const CONTEXT_GUIDANCE = `El proyecto activo y el entorno de HubSpot activo (production / sandbox) son GLOBALES a la app: cambiarlos desde el MCP cambia también lo que ve el usuario en la app y lo que usan las demás sesiones MCP abiertas.

Antes de cualquier escritura, comprueba el contexto con projects_list o hubspot_get_environment y confírmalo con el usuario si hay duda.

projects_set_active acepta "projectId" o "name" (nombre exacto, sin distinguir mayúsculas), nunca ambos. Si el nombre es ambiguo o no existe, devuelve los candidatos: pregunta al usuario, no elijas tú.

hubspot_set_environment solo activa entornos con token configurado en la app. Pasar a "production" exige "confirmProduction": true y confirmación EXPRESA del usuario en la conversación; sin ella devuelve "production-confirmation-required" y no cambia nada.

Tras cambiar de proyecto, el gate de guía se rearma si ese proyecto no tiene acuse ("guidanceAcknowledged": false): vuelve a llamar a revops_guidance antes de escribir.`;

function envSummaries(config: HubSpotConfig | null): EnvSummary[] {
  if (!config) return [];
  return ENVIRONMENTS.flatMap((environment) => {
    const env = config.environments[environment];
    return env ? [{ environment, portalId: env.portalId, portalName: env.portalName }] : [];
  });
}

function toSummary(
  project: Project,
  activeProjectId: string,
  config: HubSpotConfig | null,
): ProjectSummary {
  return {
    id: project.id,
    name: project.name,
    description: project.description,
    lastOpenedAt: project.lastOpenedAt,
    active: project.id === activeProjectId,
    hubspot: {
      activeEnvironment: config?.activeEnvironment ?? null,
      environments: envSummaries(config),
    },
  };
}

function resolveProject(
  projects: Project[],
  input: { projectId?: string; name?: string },
): Project {
  const hasId = typeof input.projectId === 'string' && input.projectId.length > 0;
  const hasName = typeof input.name === 'string' && input.name.trim().length > 0;
  if (hasId === hasName) throw new Error('Indica exactamente uno de "projectId" o "name".');
  const available = projects.map((p) => ({ id: p.id, name: p.name }));
  if (hasId) {
    const found = projects.find((p) => p.id === input.projectId);
    if (!found) {
      throw new Error(
        `Proyecto no encontrado: ${input.projectId}. Disponibles: ${JSON.stringify(available)}`,
      );
    }
    return found;
  }
  const wanted = (input.name as string).trim().toLowerCase();
  const matches = projects.filter((p) => p.name.trim().toLowerCase() === wanted);
  if (matches.length === 0) {
    throw new Error(
      `Proyecto no encontrado: ${input.name}. Disponibles: ${JSON.stringify(available)}`,
    );
  }
  if (matches.length > 1) {
    const candidates = matches.map((p) => ({ id: p.id, name: p.name }));
    throw new Error(
      `Nombre ambiguo: ${input.name}. Usa "projectId". Candidatos: ${JSON.stringify(candidates)}`,
    );
  }
  return matches[0];
}

export function registerContextTools(registry: McpRegistry, deps: ContextToolsDeps): void {
  if (registry.has('projects_list')) return;
  const feature = 'context';

  if (!guidanceRegistry.getAll().some((s) => s.featureKey === feature)) {
    guidanceRegistry.register({
      featureKey: feature,
      title: 'Contexto activo: proyecto y entorno',
      order: 5,
      body: CONTEXT_GUIDANCE,
    });
  }

  registry.register({
    name: 'projects_list',
    description:
      'Lista los proyectos de la app, marca el activo e indica los entornos de HubSpot configurados de cada uno.',
    inputSchema: { type: 'object', properties: {} },
    featureKey: feature,
    handler: (_input, ctx) => {
      const projects = deps.projects
        .list()
        .map((p) => toSummary(p, ctx.projectId, deps.hubspot.getStatus(p.id)));
      return Promise.resolve({ activeProjectId: ctx.projectId || null, projects });
    },
  });

  registry.register({
    name: 'projects_set_active',
    description:
      'Cambia el proyecto activo de la app (afecta a la UI y a todas las sesiones MCP). Acepta "projectId" o "name" exacto, no ambos.',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string' }, name: { type: 'string' } },
    },
    featureKey: feature,
    handler: async (input, ctx) => {
      const target = resolveProject(
        deps.projects.list(),
        (input ?? {}) as { projectId?: string; name?: string },
      );
      const changed = target.id !== ctx.projectId;
      const project = changed ? deps.projects.setActive(target.id) : target;
      deps.activeContext.setProject(project, 'mcp');
      return {
        changed,
        project: toSummary(project, project.id, deps.hubspot.getStatus(project.id)),
        guidanceAcknowledged: deps.hasGuidance(project.id),
      };
    },
  });

  registry.register({
    name: 'hubspot_get_environment',
    description:
      'Devuelve el entorno de HubSpot activo (production / sandbox) del proyecto activo y los entornos configurados.',
    inputSchema: { type: 'object', properties: {} },
    featureKey: feature,
    handler: async (_input, ctx) => {
      if (!ctx.projectId) throw new Error('No hay proyecto activo.');
      const config = deps.hubspot.getStatus(ctx.projectId);
      return {
        projectId: ctx.projectId,
        activeEnvironment: config?.activeEnvironment ?? null,
        environments: envSummaries(config),
      };
    },
  });

  registry.register({
    name: 'hubspot_set_environment',
    description:
      'Cambia el entorno de HubSpot activo del proyecto activo (afecta a la UI y a todas las sesiones MCP). ' +
      'Pasar a "production" exige "confirmProduction": true tras confirmación expresa del usuario.',
    inputSchema: {
      type: 'object',
      properties: {
        environment: { type: 'string', enum: ENVIRONMENTS },
        confirmProduction: { type: 'boolean' },
      },
      required: ['environment'],
    },
    featureKey: feature,
    requiresGuidance: true,
    handler: async (input, ctx) => {
      const { environment, confirmProduction } = (input ?? {}) as {
        environment: HubSpotEnvironment;
        confirmProduction?: boolean;
      };
      if (!ctx.projectId) throw new Error('No hay proyecto activo.');
      const config = deps.hubspot.getStatus(ctx.projectId);
      if (!config) throw new Error('El proyecto activo no tiene configuración de HubSpot.');
      const target = config.environments[environment];
      if (!target) {
        throw new Error(`Sin token para el entorno ${environment}; configúralo en la app.`);
      }
      const previous = config.activeEnvironment;
      if (previous === environment) {
        return {
          changed: false,
          previous,
          environment,
          portalId: target.portalId,
          portalName: target.portalName,
        };
      }
      if (environment === 'production' && confirmProduction !== true) {
        const blocked: ProductionConfirmationRequired = {
          blocked: true,
          reason: 'production-confirmation-required',
          message:
            'Cambio a producción no aplicado. Pide confirmación expresa al usuario y vuelve a llamar con "confirmProduction": true.',
          next: 'hubspot_set_environment',
        };
        return blocked;
      }
      const result = deps.hubspot.setEnvironment({ projectId: ctx.projectId, environment });
      if (!result.success) throw new Error(result.error ?? 'No se pudo cambiar el entorno.');
      deps.activeContext.notifyEnvironment(ctx.projectId, environment, 'mcp');
      return {
        changed: true,
        previous,
        environment,
        portalId: target.portalId,
        portalName: target.portalName,
      };
    },
  });
}
