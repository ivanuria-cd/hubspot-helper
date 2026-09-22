import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { ThemeProvider } from '@mui/material';
import { cdTheme } from '@renderer/theme';
import { createI18n } from '@renderer/i18n';
import type { RevOpsApi } from '@shared/types/ipc';
import { ChangelogDialog } from './ChangelogDialog';

const i18n = createI18n('es');

const api = {
  getVersion: vi.fn<() => Promise<string>>(),
  getLastSeenVersion: vi.fn<() => Promise<string | null>>(),
  setLastSeenVersion: vi.fn<(version: string) => Promise<void>>().mockResolvedValue(undefined),
};

function renderDialog() {
  return render(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider theme={cdTheme}>
        <ChangelogDialog />
      </ThemeProvider>
    </I18nextProvider>,
  );
}

beforeEach(async () => {
  await i18n.changeLanguage('es');
  api.getVersion.mockReset();
  api.getLastSeenVersion.mockReset();
  api.setLastSeenVersion.mockReset().mockResolvedValue(undefined);
  (window as unknown as { api: Partial<RevOpsApi> }).api = api as unknown as RevOpsApi;
});

describe('ChangelogDialog (SPEC-0001 §13)', () => {
  it('muestra las novedades tras actualizar y las registra al cerrar', async () => {
    api.getVersion.mockResolvedValue('1.0.3');
    api.getLastSeenVersion.mockResolvedValue('1.0.2');
    renderDialog();

    expect(await screen.findByText(i18n.t('changelog.v1_0_3.i1'))).toBeInTheDocument();
    expect(screen.getByText(i18n.t('changelog.v1_0_3.i2'))).toBeInTheDocument();
    expect(screen.getByText(i18n.t('changelog.v1_0_3.i3'))).toBeInTheDocument();

    screen.getByRole('button', { name: i18n.t('changelog.close') }).click();
    await waitFor(() => expect(api.setLastSeenVersion).toHaveBeenCalledWith('1.0.3'));
  });

  it('sin versión registrada asume la 1.0.2 y muestra las novedades', async () => {
    api.getVersion.mockResolvedValue('1.0.3');
    api.getLastSeenVersion.mockResolvedValue(null);
    renderDialog();

    expect(await screen.findByText(i18n.t('changelog.v1_0_3.i1'))).toBeInTheDocument();
  });

  it('sin versión registrada y ya en la asumida, no muestra nada', async () => {
    api.getVersion.mockResolvedValue('1.0.2');
    api.getLastSeenVersion.mockResolvedValue(null);
    renderDialog();

    await waitFor(() => expect(api.getLastSeenVersion).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.setLastSeenVersion).not.toHaveBeenCalled();
  });

  it('no se muestra si la versión ya se vio', async () => {
    api.getVersion.mockResolvedValue('1.0.3');
    api.getLastSeenVersion.mockResolvedValue('1.0.3');
    renderDialog();

    await waitFor(() => expect(api.getLastSeenVersion).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.setLastSeenVersion).not.toHaveBeenCalled();
  });

  it('no se muestra si la versión no documenta novedades', async () => {
    api.getVersion.mockResolvedValue('9.9.9');
    api.getLastSeenVersion.mockResolvedValue('1.0.3');
    renderDialog();

    await waitFor(() => expect(api.setLastSeenVersion).toHaveBeenCalledWith('9.9.9'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
