import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { ThemeProvider } from '@mui/material';
import { cdTheme } from '@renderer/theme';
import { createI18n } from '@renderer/i18n';
import { SnackbarProvider } from '@shared/components/feedback';
import { useShellStore } from '@renderer/app/store/shell-store';
import type { RevOpsApi } from '@shared/types/ipc';
import { UpdateBanner } from './UpdateBanner';

const i18n = createI18n('es');
const quitAndInstall = vi.fn<() => Promise<void>>();

function renderBanner() {
  return render(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider theme={cdTheme}>
        <SnackbarProvider>
          <UpdateBanner />
        </SnackbarProvider>
      </ThemeProvider>
    </I18nextProvider>,
  );
}

beforeEach(async () => {
  await i18n.changeLanguage('es');
  quitAndInstall.mockReset().mockResolvedValue(undefined);
  (window as unknown as { api: Partial<RevOpsApi> }).api = {
    quitAndInstall,
  } as unknown as RevOpsApi;
  useShellStore.setState({ updateStatus: null });
});

describe('UpdateBanner (SPEC-0001 §12)', () => {
  it('con la actualización descargada ofrece reiniciar e instalar', async () => {
    useShellStore.setState({ updateStatus: { state: 'downloaded', version: '1.0.3' } });
    renderBanner();

    expect(screen.getByRole('status')).toHaveTextContent('1.0.3');
    screen.getByRole('button', { name: i18n.t('update.restartNow') }).click();
    await waitFor(() => expect(quitAndInstall).toHaveBeenCalledTimes(1));
  });

  it('«Más tarde» oculta el banner sin instalar', async () => {
    useShellStore.setState({ updateStatus: { state: 'downloaded', version: '1.0.3' } });
    renderBanner();

    screen.getByRole('button', { name: i18n.t('update.later') }).click();
    // El Collapse deja el nodo en el DOM con `visibility: hidden`: deja de tener rol accesible.
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(quitAndInstall).not.toHaveBeenCalled();
  });

  it('con la actualización solo disponible no hay acciones', () => {
    useShellStore.setState({ updateStatus: { state: 'available', version: '1.0.3' } });
    renderBanner();

    expect(
      screen.queryByRole('button', { name: i18n.t('update.restartNow') }),
    ).not.toBeInTheDocument();
  });

  it('sin actualización no renderiza nada', () => {
    const { container } = renderBanner();
    expect(container).toBeEmptyDOMElement();
  });
});
