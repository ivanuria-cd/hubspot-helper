import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { ThemeProvider } from '@mui/material';
import { cdTheme } from '@renderer/theme';
import { createI18n } from '@renderer/i18n';
import { SnackbarProvider } from '@shared/components/feedback';
import { useShellStore } from '@renderer/app/store/shell-store';
import type { ContextChangedEvent, RevOpsApi } from '@shared/types/ipc';
import type { Project } from '@shared/types/project';
import {
  FROM_MCP_STATE,
  projectTargetPath,
  useMcpContextSync,
  type ContextSyncRouter,
} from './use-mcp-context-sync';

const i18n = createI18n('es');
let emit: (event: ContextChangedEvent) => void = () => undefined;
const unsubscribe = vi.fn();

function Harness({ router }: { router: ContextSyncRouter }): null {
  useMcpContextSync(router);
  return null;
}

function fakeRouter(pathname: string) {
  return { state: { location: { pathname } }, navigate: vi.fn() };
}

function renderSync(router: ContextSyncRouter) {
  return render(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider theme={cdTheme}>
        <SnackbarProvider>
          <Harness router={router} />
        </SnackbarProvider>
      </ThemeProvider>
    </I18nextProvider>,
  );
}

const project = { id: 'p1', name: 'Alfa' } as Project;

beforeEach(async () => {
  await i18n.changeLanguage('es');
  unsubscribe.mockReset();
  (window as unknown as { api: Partial<RevOpsApi> }).api = {
    onContextChanged: (callback) => {
      emit = callback;
      return unsubscribe;
    },
  } as Partial<RevOpsApi> as RevOpsApi;
  useShellStore.setState({ activeProject: project, hubspotEnvironment: 'sandbox' });
});

describe('projectTargetPath (SPEC-0018 §3)', () => {
  it('conserva la sección al cambiar de proyecto', () => {
    expect(projectTargetPath('/project/p1/config/hubspot', 'p2')).toBe(
      '/project/p2/config/hubspot',
    );
    expect(projectTargetPath('/project/p1', 'p2')).toBe('/project/p2');
  });

  it('desde la bienvenida entra al proyecto', () => {
    expect(projectTargetPath('/', 'p2')).toBe('/project/p2');
  });

  it('devuelve null si ya está en el proyecto', () => {
    expect(projectTargetPath('/project/p2/crm', 'p2')).toBeNull();
  });
});

describe('useMcpContextSync (SPEC-0018 §3)', () => {
  it('navega al proyecto nuevo marcando el origen MCP y avisa', async () => {
    const router = fakeRouter('/project/p1/properties');
    renderSync(router);
    act(() => emit({ kind: 'project', projectId: 'p2', projectName: 'Beta' }));
    expect(router.navigate).toHaveBeenCalledWith('/project/p2/properties', {
      state: FROM_MCP_STATE,
    });
    expect(
      await screen.findByText(i18n.t('mcp.contextChanged.project', { name: 'Beta' })),
    ).toBeInTheDocument();
  });

  it('no navega si ya está en el proyecto', () => {
    const router = fakeRouter('/project/p2');
    renderSync(router);
    act(() => emit({ kind: 'project', projectId: 'p2', projectName: 'Beta' }));
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it('actualiza el entorno del proyecto abierto y avisa', async () => {
    renderSync(fakeRouter('/project/p1'));
    act(() => emit({ kind: 'environment', projectId: 'p1', environment: 'production' }));
    expect(useShellStore.getState().hubspotEnvironment).toBe('production');
    expect(
      await screen.findByText(
        i18n.t('mcp.contextChanged.environment', {
          environment: i18n.t('environment.production'),
        }),
      ),
    ).toBeInTheDocument();
  });

  it('ignora el cambio de entorno de otro proyecto', () => {
    renderSync(fakeRouter('/project/p1'));
    act(() => emit({ kind: 'environment', projectId: 'p9', environment: 'production' }));
    expect(useShellStore.getState().hubspotEnvironment).toBe('sandbox');
  });

  it('se desuscribe al desmontar', () => {
    const { unmount } = renderSync(fakeRouter('/'));
    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
