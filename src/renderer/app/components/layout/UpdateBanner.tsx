import { Alert, Button, Collapse, Stack } from '@mui/material';
import { useState } from 'react';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import ScheduleIcon from '@mui/icons-material/Schedule';
import { useTranslation } from 'react-i18next';
import { useShellStore } from '@renderer/app/store/shell-store';
import { BusyButton, useSnackbar } from '@shared/components/feedback';

/** Banner no intrusivo que aparece cuando el updater anuncia una versión nueva. */
export function UpdateBanner(): JSX.Element | null {
  const { t } = useTranslation('common');
  const { notify } = useSnackbar();
  const updateStatus = useShellStore((state) => state.updateStatus);
  const [dismissed, setDismissed] = useState(false);
  const [restarting, setRestarting] = useState(false);

  const version =
    updateStatus?.state === 'available' || updateStatus?.state === 'downloaded'
      ? updateStatus.version
      : null;

  if (!version) return null;

  const downloaded = updateStatus?.state === 'downloaded';
  const messageKey = downloaded ? 'update.downloaded' : 'update.available';

  // SPEC-0001 §12: el reinicio es una acción explícita; «Más tarde» deja la instalación al cierre.
  const handleRestart = async (): Promise<void> => {
    setRestarting(true);
    try {
      await window.api.quitAndInstall();
    } catch (error) {
      setRestarting(false);
      notify({
        severity: 'error',
        message: error instanceof Error ? error.message : t('common.loadError'),
      });
    }
  };

  return (
    <Collapse in={!dismissed}>
      <Alert
        severity="info"
        onClose={downloaded ? undefined : () => setDismissed(true)}
        sx={{ borderRadius: 0 }}
        role="status"
        action={
          downloaded ? (
            <Stack direction="row" spacing={1}>
              <BusyButton
                size="small"
                variant="contained"
                busy={restarting}
                startIcon={<RestartAltIcon />}
                onClick={() => void handleRestart()}
              >
                {t('update.restartNow')}
              </BusyButton>
              <Button
                size="small"
                startIcon={<ScheduleIcon />}
                disabled={restarting}
                onClick={() => setDismissed(true)}
              >
                {t('update.later')}
              </Button>
            </Stack>
          ) : undefined
        }
      >
        {t(messageKey, { version })}
      </Alert>
    </Collapse>
  );
}
