import { useState } from 'react';
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Divider,
  Drawer,
  IconButton,
  List,
  ListItem,
  ListItemText,
  Stack,
  Typography,
} from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import EditIcon from '@mui/icons-material/Edit';
import DeleteIcon from '@mui/icons-material/Delete';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import SwapHorizIcon from '@mui/icons-material/SwapHoriz';
import { useTranslation } from 'react-i18next';
import type { DataOrigin, HsPropertyChange, PropertyEntry } from '@shared/types/properties';
import type { HubSpotEnvironment } from '@shared/types/hubspot';
import { useConfirm } from '@shared/components/feedback';
import { SIDE_PANEL_WIDTH } from '@shared/components/layout-constants';
import { StatusBadge } from './StatusBadge';
import { destName } from '../utils/dest-name';
import { isBlockedEntry } from '../utils/is-blocked';

interface EntryPanelProps {
  entry: PropertyEntry | null;
  origins: DataOrigin[];
  busy?: boolean;
  onClose: () => void;
  onEdit: (entry: PropertyEntry) => void;
  onDelete: (entryId: string) => void;
  onApply: (changeId: string, environment: HubSpotEnvironment) => Promise<void>;
  onConvert?: (entryId: string) => void;
}

export function EntryPanel({
  entry,
  origins,
  busy,
  onClose,
  onEdit,
  onDelete,
  onApply,
  onConvert,
}: EntryPanelProps): JSX.Element {
  const { t } = useTranslation('common');
  const askConfirm = useConfirm();
  const originName = new Map(origins.map((o) => [o.id, o.name]));
  const [confirm, setConfirm] = useState<HsPropertyChange | null>(null);

  const handleDelete = async (entryId: string): Promise<void> => {
    const ok = await askConfirm({
      tone: 'danger',
      title: t('properties.deleteEntryTitle'),
      body: t('properties.deleteEntryBody'),
    });
    if (ok) onDelete(entryId);
  };

  const apply = async (environment: HubSpotEnvironment): Promise<void> => {
    if (!confirm) return;
    await onApply(confirm.id, environment);
    setConfirm(null);
  };

  return (
    <Drawer anchor="right" open={Boolean(entry)} onClose={onClose}>
      <Box
        sx={{ width: SIDE_PANEL_WIDTH, maxWidth: '100vw', p: 3, overflowX: 'hidden' }}
        role="region"
        aria-label={t('properties.panel.definition')}
      >
        {entry ? (
          <>
            <Stack direction="row" alignItems="center" spacing={1} sx={{ minWidth: 0 }}>
              <Typography variant="h6" sx={{ flexGrow: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                {entry.name}
              </Typography>
              <Box sx={{ flexShrink: 0 }}>
                <StatusBadge status={entry.hubspotStatus} />
              </Box>
              <IconButton
                aria-label={t('properties.wizard.editTitle')}
                sx={{ flexShrink: 0 }}
                onClick={() => onEdit(entry)}
              >
                <EditIcon />
              </IconButton>
              <IconButton
                aria-label={t('properties.panel.delete')}
                sx={{ flexShrink: 0 }}
                onClick={() => void handleDelete(entry.id)}
              >
                <DeleteIcon />
              </IconButton>
              <IconButton
                aria-label={t('properties.panel.close')}
                sx={{ flexShrink: 0 }}
                onClick={onClose}
              >
                <CloseIcon />
              </IconButton>
            </Stack>

            <Divider sx={{ my: 2 }} />
            <Typography variant="caption" color="text.primary">
              {t('properties.panel.object')}
            </Typography>
            <Typography variant="body2" gutterBottom>
              {entry.objectType}
            </Typography>
            <Typography variant="caption" color="text.primary">
              {t('properties.entry.dest')}
            </Typography>
            <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
              {destName(entry)}
              {entry.hubspotProperty.mode === 'new' ? ` (${t('properties.wizard.new')})` : ''}
            </Typography>
            {isBlockedEntry(entry) && onConvert ? (
              <Button
                variant="outlined"
                size="small"
                startIcon={<SwapHorizIcon />}
                sx={{ mt: 1 }}
                onClick={() => onConvert(entry.id)}
              >
                {t('properties.actions.convertToNew')}
              </Button>
            ) : null}
            {entry.hubspotProperty.definition?.description ? (
              <>
                <Typography variant="caption" color="text.primary">
                  {t('properties.panel.description')}
                </Typography>
                <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>
                  {entry.hubspotProperty.definition.description}
                </Typography>
              </>
            ) : null}
            <Typography variant="caption" color="text.primary">
              {t('properties.panel.formField')}
            </Typography>
            <Typography variant="body2">
              {entry.hubspotProperty.definition?.formField === true
                ? t('properties.panel.formFieldOn')
                : entry.hubspotProperty.definition?.formField === false
                  ? t('properties.panel.formFieldOff')
                  : t('properties.panel.formFieldDefault')}
            </Typography>

            <Divider sx={{ my: 2 }} />
            <Typography variant="subtitle2" gutterBottom>
              {t('properties.entry.sources')}
            </Typography>
            {entry.sources.length === 0 ? (
              <Typography variant="body2" color="text.primary">
                {t('properties.entry.noSources')}
              </Typography>
            ) : (
              <List dense disablePadding>
                {entry.sources.map((source) => (
                  <ListItem key={source.id} disableGutters>
                    <ListItemText
                      primary={`${originName.get(source.originId) ?? source.originId} · ${source.sourceField}`}
                      secondary={`${t('properties.wizard.kind')}: ${t(`properties.kinds.${source.definition.kind}`)}`}
                      primaryTypographyProps={{ sx: { overflowWrap: 'anywhere' } }}
                      secondaryTypographyProps={{ sx: { overflowWrap: 'anywhere' } }}
                    />
                  </ListItem>
                ))}
              </List>
            )}

            <Divider sx={{ my: 2 }} />
            <Typography variant="subtitle2" gutterBottom>
              {t('properties.panel.pendingChanges')}
            </Typography>
            {entry.pendingChanges?.length ? (
              <Stack spacing={1}>
                {entry.pendingChanges.map((change) => {
                  const done = change.appliedToProduction
                    ? t('properties.changes.productionDone')
                    : change.appliedToSandbox
                      ? t('properties.changes.sandboxDone')
                      : null;
                  return (
                    <Stack key={change.id} spacing={0.5}>
                      <Button
                        variant="outlined"
                        size="small"
                        startIcon={<CheckCircleIcon />}
                        disabled={busy}
                        onClick={() => setConfirm(change)}
                        sx={{
                          justifyContent: 'flex-start',
                          textTransform: 'none',
                          textAlign: 'left',
                          overflowWrap: 'anywhere',
                        }}
                      >
                        {change.summary}
                      </Button>
                      {done ? (
                        <Typography variant="caption" color="text.primary">
                          {t('properties.panel.applied')}: {done}
                        </Typography>
                      ) : null}
                    </Stack>
                  );
                })}
              </Stack>
            ) : (
              <Typography variant="body2" color="text.primary">
                {t('properties.panel.noChanges')}
              </Typography>
            )}
          </>
        ) : null}
      </Box>

      <Dialog open={Boolean(confirm)} onClose={() => setConfirm(null)}>
        <DialogTitle>{t('properties.panel.applyTitle')}</DialogTitle>
        <DialogContent>
          <DialogContentText sx={{ mb: 1, overflowWrap: 'anywhere' }}>
            {confirm?.summary}
          </DialogContentText>
          <DialogContentText variant="body2">{t('properties.panel.applyHint')}</DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button startIcon={<CloseIcon />} onClick={() => setConfirm(null)}>
            {t('properties.wizard.cancel')}
          </Button>
          <Button
            variant="outlined"
            startIcon={<CheckCircleIcon />}
            disabled={busy}
            onClick={() => apply('sandbox')}
          >
            {t('properties.changes.applySandbox')}
          </Button>
          <Button
            variant="contained"
            startIcon={<CheckCircleIcon />}
            disabled={busy}
            onClick={() => apply('production')}
          >
            {t('properties.changes.applyProduction')}
          </Button>
        </DialogActions>
      </Dialog>
    </Drawer>
  );
}
