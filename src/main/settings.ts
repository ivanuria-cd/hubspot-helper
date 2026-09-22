import Store from 'electron-store';
import {
  DEFAULT_LANGUAGE,
  isSupportedLanguage,
  type SupportedLanguage,
} from '@shared/i18n/languages';

interface SettingsSchema {
  language: SupportedLanguage;
  /** Última versión cuyas novedades ya se mostraron (SPEC-0001 §13). */
  lastSeenVersion?: string;
}

const store = new Store<SettingsSchema>({
  name: 'settings',
  defaults: { language: DEFAULT_LANGUAGE },
});

export function getLanguage(): SupportedLanguage {
  const value = store.get('language', DEFAULT_LANGUAGE);
  return isSupportedLanguage(value) ? value : DEFAULT_LANGUAGE;
}

export function setLanguage(language: SupportedLanguage): void {
  if (isSupportedLanguage(language)) {
    store.set('language', language);
  }
}

export function getLastSeenVersion(): string | null {
  const value = store.get('lastSeenVersion');
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function setLastSeenVersion(version: string): void {
  if (typeof version === 'string' && version.length > 0) {
    store.set('lastSeenVersion', version);
  }
}
