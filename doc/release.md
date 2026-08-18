# Publicación de releases (SPEC-0017)

Compilación y publicación de los instaladores de Windows y macOS mediante GitHub Actions (`.github/workflows/release.yml`).

## Cómo cortar una versión

1. Actualizar `version` en `package.json` **y en `package-lock.json`** (raíz y `packages[""]`). `electron-updater` compara contra el valor de `package.json`.
2. Mergear a `main` (el workflow debe existir en `main`).
3. Crear un tag `vX.Y.Z` **igual** que la `version` y empujarlo. El push del tag dispara el workflow.
4. El workflow compila en `windows-latest` y `macos-latest` (en serie) y publica los artefactos en un release de `ivanuria-cd/hubspot-helper`. El release nace **publicado**, no en borrador (`releaseType: release` en `electron-builder.yml`): `electron-updater` ignora los borradores.
5. Cada job termina con el paso **Verify release assets**, que consulta la API de releases del tag y falla si el release no existe, está en borrador o le falta el fichero de metadatos del updater (`latest.yml` en Windows, `latest-mac.yml` en macOS). Un run en verde significa que la versión es realmente instalable y actualizable.

Alternativa sin tag: pestaña _Actions_ → _Release_ → _Run workflow_ (`workflow_dispatch`). En ese caso la verificación usa `v<version de package.json>`.

Comprobación externa rápida (debe responder `200`):

```
curl -s -o NUL -w "%{http_code}\n" -L "https://github.com/ivanuria-cd/hubspot-helper/releases/latest/download/latest.yml"
```

## Artefactos

| Plataforma | Instalador                                             | Metadatos updater |
| ---------- | ------------------------------------------------------ | ----------------- |
| Windows    | `RevOps Assistant Setup <version>.exe` (+ `.blockmap`) | `latest.yml`      |
| macOS      | `RevOps Assistant-<version>.dmg` (+ `.zip`)            | `latest-mac.yml`  |

## Sin firma de código

Esta configuración **no firma** los binarios (decisión SPEC-0017 §2). Consecuencias:

- **Windows / SmartScreen:** al ejecutar el `.exe` aparece «Windows protegió su PC». El usuario pulsa _Más información_ → _Ejecutar de todas formas_.
- **macOS / Gatekeeper:** el `.dmg` no está firmado ni notarizado. Al abrir la app macOS la bloquea. Para abrirla: clic derecho sobre la app → _Abrir_, o en terminal:

  ```
  xattr -dr com.apple.quarantine "/Applications/RevOps Assistant.app"
  ```

Firmar quitaría estos avisos (Apple Developer para macOS; Azure Trusted Signing para Windows) y se aborda en un SPEC futuro.

## Arquitectura del .dmg

`macos-latest` es Apple Silicon (arm64) → el `.dmg` sale **arm64** y **no** corre nativo en Macs Intel. Para cubrir Intel/universal habría que ajustar el target (`--x64` / `--universal` en `release:mac`), pendiente de una iteración posterior.

## Token

El workflow usa `secrets.GITHUB_TOKEN` (permiso `contents: write` sobre el propio repo). No requiere crear ni configurar ningún secret adicional.
