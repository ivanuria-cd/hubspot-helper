/**
 * Novedades por versión (SPEC-0001 §13).
 *
 * MANTENIMIENTO MANUAL: cada release añade aquí su entrada y las claves i18n correspondientes en
 * los 7 locales (`changelog.v<mayor>_<menor>_<parche>.iN`). No se genera desde los commits ni desde
 * el cuerpo de la Release de GitHub (SPEC-0001 §13.8).
 */
/**
 * Versión que se asume instalada cuando `lastSeenVersion` no está registrado: 1.0.2 es la última
 * build anterior a §13, que todavía no persistía nada.
 */
export const ASSUMED_PREVIOUS_VERSION = '1.0.2';

export const RELEASE_NOTES: Record<string, string[]> = {
  '1.0.3': ['changelog.v1_0_3.i1', 'changelog.v1_0_3.i2', 'changelog.v1_0_3.i3'],
  '1.0.4': ['changelog.v1_0_4.i1', 'changelog.v1_0_4.i2'],
};

/** Claves i18n de las novedades de `version`, o `[]` si esa versión no documenta ninguna. */
export function releaseNotesFor(version: string): string[] {
  return RELEASE_NOTES[version] ?? [];
}
