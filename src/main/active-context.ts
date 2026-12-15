/**
 * Contexto activo del proceso main (SPEC-0018 §4.1): proyecto activo compartido por IPC y MCP,
 * y notificación de cambios de proyecto/entorno para sincronizar la UI.
 */
import type { HubSpotEnvironment } from '@shared/types/hubspot';
import type { ContextChangedEvent } from '@shared/types/ipc';

export type ContextChangeOrigin = 'ui' | 'mcp';

export type ActiveContextEvent = ContextChangedEvent & { origin: ContextChangeOrigin };

export interface ActiveContext {
  getProjectId(): string;
  /** Con origen `ui` no emite si el proyecto no cambia; con `mcp` emite siempre para que la UI lo abra. */
  setProject(project: { id: string; name: string }, origin: ContextChangeOrigin): void;
  notifyEnvironment(
    projectId: string,
    environment: HubSpotEnvironment,
    origin: ContextChangeOrigin,
  ): void;
  onChange(listener: (event: ActiveContextEvent) => void): () => void;
}

export function createActiveContext(initialProjectId = ''): ActiveContext {
  let projectId = initialProjectId;
  const listeners = new Set<(event: ActiveContextEvent) => void>();

  const emit = (event: ActiveContextEvent): void => {
    for (const listener of listeners) listener(event);
  };

  return {
    getProjectId: () => projectId,

    setProject(project, origin) {
      const changed = project.id !== projectId;
      projectId = project.id;
      if (!changed && origin === 'ui') return;
      emit({ kind: 'project', projectId: project.id, projectName: project.name, origin });
    },

    notifyEnvironment(targetProjectId, environment, origin) {
      emit({ kind: 'environment', projectId: targetProjectId, environment, origin });
    },

    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
