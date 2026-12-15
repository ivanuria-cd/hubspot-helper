import { describe, it, expect, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { ThemeProvider } from '@mui/material';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { cdTheme } from '@renderer/theme';
import { createI18n } from '@renderer/i18n';
import { SnackbarProvider } from '@shared/components/feedback';
import { DriveDirtyGuard } from './DriveDirtyGuard';

const i18n = createI18n('es');

function setup() {
  const router = createMemoryRouter(
    [
      {
        path: '/project/:projectId',
        element: (
          <DriveDirtyGuard
            dirty
            projectId="p1"
            featureKey="test"
            onUpdate={() => Promise.resolve({ success: true })}
          />
        ),
      },
    ],
    { initialEntries: ['/project/p1'] },
  );
  render(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider theme={cdTheme}>
        <SnackbarProvider>
          <RouterProvider router={router} />
        </SnackbarProvider>
      </ThemeProvider>
    </I18nextProvider>,
  );
  return router;
}

beforeEach(async () => {
  await i18n.changeLanguage('es');
  localStorage.clear();
});

describe('DriveDirtyGuard (SPEC-0004 §15.3 / SPEC-0018 D5)', () => {
  it('con cambios sin actualizar bloquea la navegación normal', async () => {
    const router = setup();
    await act(() => router.navigate('/project/p2'));
    expect(router.state.location.pathname).toBe('/project/p1');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('no bloquea la navegación originada por el MCP', async () => {
    const router = setup();
    await act(() => router.navigate('/project/p2', { state: { fromMcp: true } }));
    expect(router.state.location.pathname).toBe('/project/p2');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
