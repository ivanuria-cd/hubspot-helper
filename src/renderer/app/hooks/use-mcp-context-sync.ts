import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useShellStore } from '@renderer/app/store/shell-store';
import { useSnackbar } from '@shared/components/feedback';

/** Subconjunto del router de datos que necesita la sincronización (inyectable en tests). */
export interface ContextSyncRouter {
  state: { location: { pathname: string } };
  navigate(to: string, options?: { state?: unknown }): unknown;
}

/** Estado de navegación que marca un cambio originado por el MCP (lo respeta `DriveDirtyGuard`). */
export const FROM_MCP_STATE = { fromMcp: true } as const;

/** Ruta destino al cambiar de proyecto conservando la sección; `null` si ya está en él. */
export function projectTargetPath(pathname: string, projectId: string): string | null {
  const match = /^\/project\/([^/]+)(\/.*)?$/.exec(pathname);
  if (!match) return `/project/${projectId}`;
  if (match[1] === projectId) return null;
  return `/project/${projectId}${match[2] ?? ''}`;
}

/** Sincroniza la UI con los cambios de proyecto/entorno hechos desde el MCP (SPEC-0018 §3). */
export function useMcpContextSync(router: ContextSyncRouter): void {
  const { notify } = useSnackbar();
  const { t } = useTranslation();

  useEffect(() => {
    const subscribe = window.api.onContextChanged;
    if (typeof subscribe !== 'function') return undefined;
    return subscribe((event) => {
      if (event.kind === 'project') {
        const target = projectTargetPath(router.state.location.pathname, event.projectId);
        if (!target) return;
        void router.navigate(target, { state: FROM_MCP_STATE });
        notify({
          message: t('mcp.contextChanged.project', { name: event.projectName }),
          severity: 'info',
        });
        return;
      }
      const { activeProject, hubspotEnvironment, setHubspotEnvironment } = useShellStore.getState();
      if (activeProject?.id !== event.projectId || hubspotEnvironment === event.environment) return;
      setHubspotEnvironment(event.environment);
      notify({
        message: t('mcp.contextChanged.environment', {
          environment: t(`environment.${event.environment}`),
        }),
        severity: 'info',
      });
    });
  }, [router, notify, t]);
}
