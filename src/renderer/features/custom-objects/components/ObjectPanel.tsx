import { Box, Button, Chip, Divider, Drawer, IconButton, Stack, Typography } from '@mui/material';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import EditIcon from '@mui/icons-material/Edit';
import ArchiveIcon from '@mui/icons-material/Archive';
import DeleteIcon from '@mui/icons-material/Delete';
import CloseIcon from '@mui/icons-material/Close';
import { useTranslation } from 'react-i18next';
import {
  CUSTOM_OBJECT_ENVIRONMENTS,
  deriveStatus,
  pendingChangesOf,
  type CustomObjectDefinition,
} from '@shared/types/custom-objects';
import type { HubSpotEnvironment } from '@shared/types/hubspot';
import { useConfirm } from '@shared/components/feedback';
import { SIDE_PANEL_WIDTH } from '@shared/components/layout-constants';
import { ObjectStatusBadge } from './ObjectStatusBadge';

interface ObjectPanelProps {
  definition: CustomObjectDefinition | null;
  busy: boolean;
  onApply: (changeId: string, environment: HubSpotEnvironment) => Promise<void>;
  onClose: () => void;
  onEdit: (definition: CustomObjectDefinition) => void;
  onArchive: (definition: CustomObjectDefinition) => void;
  onDelete: (objectId: string) => Promise<void>;
}

export function ObjectPanel({
  definition,
  busy,
  onApply,
  onClose,
  onEdit,
  onArchive,
  onDelete,
}: ObjectPanelProps): JSX.Element {
  const { t } = useTranslation('common');
  const askConfirm = useConfirm();

  const handleArchive = async (def: CustomObjectDefinition): Promise<void> => {
    const ok = await askConfirm({
      tone: 'danger',
      title: t('customObjects.archiveConfirmTitle'),
      body: t('customObjects.archiveConfirmBody'),
    });
    if (ok) onArchive(def);
  };

  const handleDelete = async (objectId: string): Promise<void> => {
    const ok = await askConfirm({
      tone: 'danger',
      title: t('customObjects.deleteDraftTitle'),
      body: t('customObjects.deleteDraftBody'),
    });
    if (ok) await onDelete(objectId);
  };

  return (
    <Drawer anchor="right" open={Boolean(definition)} onClose={onClose}>
      <Box
        sx={{ width: SIDE_PANEL_WIDTH, p: 3 }}
        role="region"
        aria-label={t('customObjects.panel.title')}
      >
        {definition ? (
          <Stack spacing={2}>
            <Stack direction="row" alignItems="center" spacing={1}>
              <Typography variant="h6" sx={{ flexGrow: 1 }}>
                {definition.labels.singular}
              </Typography>
              <ObjectStatusBadge status={deriveStatus(definition)} />
              <IconButton
                aria-label={t('customObjects.panel.edit')}
                onClick={() => onEdit(definition)}
              >
                <EditIcon />
              </IconButton>
              <IconButton
                aria-label={t('customObjects.panel.archive')}
                color="error"
                disabled={busy}
                onClick={() => void handleArchive(definition)}
              >
                <ArchiveIcon />
              </IconButton>
              <IconButton
                aria-label={t('customObjects.panel.deleteDraft')}
                onClick={() => void handleDelete(definition.id)}
              >
                <DeleteIcon />
              </IconButton>
              <IconButton aria-label={t('customObjects.panel.close')} onClick={onClose}>
                <CloseIcon />
              </IconButton>
            </Stack>

            <Typography color="text.primary">
              {t('customObjects.panel.name')}: {definition.name}
            </Typography>
            <Typography color="text.primary">
              {t('customObjects.panel.primary')}: {definition.primaryDisplayProperty}
            </Typography>

            <Box>
              <Typography variant="subtitle2">{t('customObjects.panel.environments')}</Typography>
              {CUSTOM_OBJECT_ENVIRONMENTS.map((env) => {
                const envState = definition.environments[env];
                return (
                  <Typography key={env} variant="body2" color="text.primary">
                    {t(`customObjects.panel.${env}`)}:{' '}
                    {t(`customObjects.envStatus.${envState.status}`)}
                    {envState.objectTypeId ? ` · ${envState.objectTypeId}` : ''}
                  </Typography>
                );
              })}
            </Box>

            <Box>
              <Typography variant="subtitle2">{t('customObjects.panel.properties')}</Typography>
              <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap sx={{ mt: 0.5 }}>
                {definition.properties.map((p) => (
                  <Chip
                    key={p.name}
                    size="small"
                    variant="outlined"
                    label={`${p.label} (${p.type})`}
                  />
                ))}
              </Stack>
            </Box>

            <Divider />
            <Typography variant="subtitle2">{t('customObjects.panel.pendingChanges')}</Typography>
            {pendingChangesOf(definition).length === 0 ? (
              <Typography variant="body2" color="text.primary">
                {t('customObjects.panel.noChanges')}
              </Typography>
            ) : (
              CUSTOM_OBJECT_ENVIRONMENTS.map((env) => {
                const change = definition.environments[env].pendingChange;
                if (!change) return null;
                return (
                  <Box key={env}>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                      {change.summary}
                    </Typography>
                    <Button
                      size="small"
                      variant={env === 'production' ? 'contained' : 'outlined'}
                      startIcon={<CheckCircleIcon />}
                      disabled={busy}
                      sx={{ mt: 0.5 }}
                      onClick={() => onApply(change.id, env)}
                    >
                      {t(
                        `customObjects.changes.${env === 'production' ? 'applyProduction' : 'applySandbox'}`,
                      )}
                    </Button>
                  </Box>
                );
              })
            )}
          </Stack>
        ) : null}
      </Box>
    </Drawer>
  );
}
