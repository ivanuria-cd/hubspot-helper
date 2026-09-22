import { useEffect, useState } from 'react';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  List,
  ListItem,
  ListItemText,
} from '@mui/material';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import { useTranslation } from 'react-i18next';
import { ASSUMED_PREVIOUS_VERSION, releaseNotesFor } from '@shared/changelog';

/**
 * Novedades de la versión instalada, una sola vez tras actualizar (SPEC-0001 §13).
 * Sin versión previa registrada se asume `ASSUMED_PREVIOUS_VERSION`: las instalaciones anteriores
 * a §13 no guardaban nada y sí deben ver las novedades al actualizar.
 */
export function ChangelogDialog(): JSX.Element | null {
  const { t } = useTranslation('common');
  const [version, setVersion] = useState<string | null>(null);
  const [items, setItems] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [current, stored] = await Promise.all([
        window.api.getVersion(),
        window.api.getLastSeenVersion(),
      ]);
      const lastSeen = stored ?? ASSUMED_PREVIOUS_VERSION;
      if (cancelled || current === lastSeen) return;
      const notes = releaseNotesFor(current);
      if (notes.length === 0) {
        await window.api.setLastSeenVersion(current);
        return;
      }
      setVersion(current);
      setItems(notes);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleClose = async (): Promise<void> => {
    if (version) await window.api.setLastSeenVersion(version);
    setVersion(null);
  };

  if (!version) return null;

  return (
    <Dialog open onClose={() => void handleClose()} aria-labelledby="changelog-title">
      <DialogTitle id="changelog-title">{t('changelog.title', { version })}</DialogTitle>
      <DialogContent>
        <List dense disablePadding>
          {items.map((key) => (
            <ListItem key={key} disableGutters>
              <ListItemText primary={t(key)} />
            </ListItem>
          ))}
        </List>
      </DialogContent>
      <DialogActions>
        <Button
          variant="contained"
          startIcon={<CheckCircleIcon />}
          onClick={() => void handleClose()}
        >
          {t('changelog.close')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
