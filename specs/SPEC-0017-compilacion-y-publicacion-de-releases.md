# SPEC-0017 — Compilación y Publicación de Releases (CI/CD)

**Estado:** VALIDADO
**Branch:** feat/spec-0017-ci-release
**Fecha:** 2026-07-23 (iteración 2026-08-18)
**Depende de:** SPEC-0001

---

## 1. Objetivo

Automatizar la compilación de los instaladores de **Windows (nsis)** y **macOS (dmg)** y su publicación como _release_ de GitHub, habilitando el auto-updater (`electron-updater`). Resuelve la imposibilidad de generar el `.dmg` de macOS desde Windows delegando la compilación de macOS a GitHub Actions con un runner nativo.

---

## 2. Contexto y Decisiones de Diseño

### Restricción que motiva el SPEC

- El target `dmg` requiere `hdiutil`, que **solo existe en macOS**. No hay cross-compilación posible desde Windows.
- El proyecto usa el módulo nativo `keytar` (node-gyp): sus binarios se compilan por plataforma/arquitectura; no son portables entre SO.
- Conclusión: cada plataforma debe compilarse en un runner de su mismo SO.

### Base ya existente

- `electron-builder.yml` configurado: `win: nsis`, `mac: dmg`, `publish: github` (`ivanuria-cd/hubspot-helper`), `buildResources: build` (iconos ya presentes).
- `package.json` tiene `release:win` / `release:mac` (`electron-builder --<plataforma> --publish always`).
- `.github/workflows/ci.yml` solo hace unit/typecheck/lint en `ubuntu-latest`; no compila ni publica.

### Decisión de arquitectura — Opción A (VALIDADA 2026-07-23)

Todo en Actions con matriz. Un único workflow `release.yml` con matriz `[windows-latest, macos-latest]`, disparado por push de tag `v*` (y `workflow_dispatch` manual). Cada runner: `npm ci` → `npm run build` → `electron-builder --<plataforma> --publish always`.

- Ventajas: release único y consistente, reproducible, **sin `GH_TOKEN` en la máquina del usuario** (usa el `GITHUB_TOKEN` de Actions), un solo disparo produce ambos instaladores.
- **`max-parallel: 1`** en la matriz: los jobs corren en serie para evitar la carrera del release entre jobs (dos jobs creando el mismo release a la vez → posible 422/duplicado). El primer job crea el release; el segundo añade sus artefactos. Coste: ~el doble de tiempo, aceptable para releases.

_(Descartada la Opción B — Windows local + macOS en Actions — por requerir `GH_TOKEN` local y publicar desde dos orígenes.)_

### Firma de código — SIN FIRMA (VALIDADO 2026-07-23)

- Windows (nsis sin firmar): SmartScreen mostrará advertencia de editor desconocido.
- macOS (dmg sin firmar): Gatekeeper bloqueará la app («desarrollador no identificado» / «dañada»). Apertura: clic derecho → _Abrir_, o `xattr -dr com.apple.quarantine "/Applications/RevOps Assistant.app"`.
- En el runner de macOS se fija `CSC_IDENTITY_AUTO_DISCOVERY=false` para que electron-builder **no intente firmar y falle**.
- Firma + notarización real (Apple Developer ID, cert. Windows) queda **fuera de alcance** (SPEC futuro).

### Versionado y publicación

- `electron-updater` compara contra `version` de `package.json`.
- El _release_ se crea **publicado** (`publish.releaseType: release`). Ver «Iteración 2026-08-18».
- Trigger recomendado: push de tag `vX.Y.Z`. El tag debe coincidir con la `version` de `package.json`.

### Iteración 2026-08-18 — el auto-updater no detecta v1.0.1

**Síntoma:** publicada la versión `1.0.1` (tag `v1.0.1` en origin), la app instalada no se actualiza al abrirla.

**Evidencia recogida:**

- Los dos runs de `release.yml` (`v1.0.0` el 2026-07-23, `v1.0.1` el 2026-08-18) terminaron en **success**.
- El repo `ivanuria-cd/hubspot-helper` es **público** y `GET /repos/.../releases` devuelve **lista vacía**; la pestaña _Releases_ tampoco muestra ningún release ni borrador.
- `https://github.com/ivanuria-cd/hubspot-helper/releases/latest/download/latest.yml` → **404**.
- `package-lock.json` seguía en `1.0.0` mientras `package.json` iba por `1.0.1`: el bump de versión no se estaba propagando al lockfile.
- El log del job `windows-latest` acaba en `creating GitHub release  reason=release doesn't exist tag=v1.0.1 version=1.0.1`, tras `uploading` del `.exe` y del `.blockmap`. **No hay subida de `latest.yml`** ni confirmación de release creado, y el paso termina con éxito.

**Causas identificadas:**

1. **Release en borrador.** La configuración anterior dejaba el release como _draft_ y `electron-updater` ignora los drafts: aunque los artefactos estuvieran subidos, el updater nunca los vería. Se elimina el paso manual de publicación.
2. **Publicación incompleta sin fallo.** El job sale en verde sin haber dejado `latest.yml` en el repositorio. El workflow no verifica el resultado de la publicación, de modo que un release vacío o inexistente pasa desapercibido.

**Decisiones:**

- `electron-builder.yml`: `publish.releaseType: release` → el release nace publicado; se suprime el paso 5 («publicar el borrador a mano») de `doc/release.md`.
- `release.yml`: paso final de verificación que consulta la API de releases del repo y **falla** si el release del tag no existe o no contiene `latest.yml` (Windows) / `latest-mac.yml` (macOS). Un release incompleto deja de salir en verde.
- `release.yml`: `actions/checkout` y `actions/setup-node` a **v5** (el runner ya fuerza Node 24 sobre las v4 y emite aviso de deprecación).
- El bump de versión incluye **`package-lock.json`** (raíz y `packages[""]`), no solo `package.json`.
- Se corta la versión **1.0.2** (tag `v1.0.2`). El tag `v1.0.1` queda descartado: su run no dejó release y reutilizarlo obligaría a borrar y recrear el tag.
- Si tras estos cambios la subida de `latest.yml` sigue sin producirse, el fallo del paso de verificación dará el diagnóstico en el propio run.

---

## 3. Interfaz de Usuario

No aplica — infraestructura de build. No añade pantallas ni toca el runtime de la app.

---

## 4. Modelo de Datos / Contratos

### Disparadores del workflow

- `push` de tag que case `v*` (p. ej. `v1.0.0`).
- `workflow_dispatch` (ejecución manual desde la pestaña Actions).

### Artefactos publicados en el release

| Plataforma | Instalador                                             | Metadatos updater |
| ---------- | ------------------------------------------------------ | ----------------- |
| Windows    | `RevOps Assistant Setup <version>.exe` (+ `.blockmap`) | `latest.yml`      |
| macOS      | `RevOps Assistant-<version>.dmg` + `.zip`              | `latest-mac.yml`  |

### Contrato de verificación (iteración 2026-08-18)

- Endpoint consultado: `GET /repos/ivanuria-cd/hubspot-helper/releases/tags/<tag>`.
- Condición de éxito: respuesta `200`, `draft: false` y presencia del fichero de metadatos de la plataforma del job entre los `assets`.
- Cualquier otro resultado hace fallar el job.

### Ficheros afectados

- **Nuevo:** `.github/workflows/release.yml`.
- **Nuevo (doc de desarrollo):** `doc/release.md` — cómo cortar una versión.
- **Modificado (2026-08-18):** `electron-builder.yml` — `publish.releaseType: release`.
- **Modificado (2026-08-18):** `.github/workflows/release.yml` — actions v5 + paso de verificación.
- **Modificado (2026-08-18):** `doc/release.md` — se elimina el paso de publicación manual del borrador y se documenta la verificación.
- **Modificado (2026-08-18):** `package.json` y `package-lock.json` — versión `1.0.2`.

---

## 5. Implementación — Tareas Atómicas

1. **Crear `.github/workflows/release.yml`**:
   - `permissions: contents: write`.
   - `on: push (tags: v*)` + `workflow_dispatch`.
   - `strategy.matrix.os: [windows-latest, macos-latest]`, `fail-fast: false`, `max-parallel: 1`.
   - `actions/checkout@v5`, `actions/setup-node@v5` (node 20, `cache: npm`), `npm ci`.
   - Paso de empaquetado condicionado al SO: `npm run release:win` (Windows) / `npm run release:mac` (macOS).
   - `env`: `GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}`; en macOS además `CSC_IDENTITY_AUTO_DISCOVERY: false`.
2. **`doc/release.md`**: pasos para publicar (bump de versión, tag, push) + notas SmartScreen/Gatekeeper y arquitectura del `.dmg`.
3. **Comandos para la máquina del usuario** (cmd de Windows): rama + commit + push (PR); y tras el merge, tag `vX.Y.Z` + push (dispara el workflow), y/o `workflow_dispatch`.
4. **Verificación del YAML**: parseo válido en el sandbox antes de entregar.
5. **(2026-08-18) `electron-builder.yml`**: añadir `releaseType: release` bajo `publish`.
6. **(2026-08-18) `release.yml`**: subir `actions/checkout` y `actions/setup-node` a `v5`.
7. **(2026-08-18) `release.yml`**: paso final `Verify release assets`, por SO, que consulta `releases/tags/<tag>` y falla si no hay release publicado o falta el fichero de metadatos del updater. En `workflow_dispatch` (sin tag) el paso se resuelve contra `v<version de package.json>`.
8. **(2026-08-18) `doc/release.md`**: eliminar el paso «publicar el borrador manualmente», documentar el paso de verificación y el bump del lockfile.
9. **(2026-08-18) Bump a `1.0.2`**: `package.json` y `package-lock.json` (raíz y `packages[""]`); tag `v1.0.2`.

> **Arquitectura del `.dmg`:** `macos-latest` es Apple Silicon (arm64), por lo que el `.dmg` sale **arm64**. No corre nativo en Macs Intel. Si se necesita cobertura Intel/universal se ajustará el target (`--x64`/`--universal`) en una iteración posterior; se documenta en `doc/release.md`.

---

## 6. Tests Requeridos

No hay lógica de negocio. Verificación:

- **Parseo/validez del YAML** del workflow (en sandbox).
- **Ejecución real del workflow** en GitHub: build verde en ambos runners y artefactos presentes en el release _(en tu cuenta)_.
- **Paso de verificación (2026-08-18)**: el run falla si el release no existe, está en borrador o no contiene `latest.yml` / `latest-mac.yml`.
- **Comprobación externa**: `releases/latest/download/latest.yml` responde `200`.
- **Smoke de instalación**: el `.exe` y el `.dmg` arrancan la app _(en cada plataforma, en tu máquina)_.
- **Auto-updater**: con el release publicado, una versión anterior detecta la nueva _(manual)_.

---

## 7. Scopes / Permisos Necesarios

- GitHub Actions: `contents: write` (crear/editar releases del propio repo) vía `secrets.GITHUB_TOKEN`. No requiere crear PAT si el repo destino es `ivanuria-cd/hubspot-helper`.
- Sin scopes de HubSpot ni Google.
- **(Opción B)** `GH_TOKEN` local con permiso sobre el repo para `release:win`.

---

## 8. Consideraciones de Seguridad

- SPEC-0000 §11: `npm ci` (reproducible desde lockfile); no exponer tokens en logs; `GITHUB_TOKEN` por `secrets`, nunca en texto.
- Empaquetado: `electron-builder.yml` `files` limita a `out/**` + `package.json`; **no** se empaqueta `.env` ni secretos.
- Sin firma → SmartScreen (Windows) y Gatekeeper (macOS); mitigación documentada en `doc/release.md`. Firma real diferida.
- `permissions` mínimo (`contents: write`); sin otros scopes del token de Actions.
- El paso de verificación usa el `GITHUB_TOKEN` del propio run y no imprime su valor.

---

## 9. Documentación de Usuario

No genera tutorial de `doc/tutoriales/` (esos son para el usuario final de la app, no para quien compila). Se añade **documentación de desarrollo** en `doc/release.md` con el procedimiento de corte de versión y las notas de SmartScreen/Gatekeeper.

---

## 10. Criterios de Aceptación

- [ ] `release.yml` parsea y es válido.
- [ ] Push de tag `v*` dispara el workflow y compila Windows + macOS sin error.
- [ ] El release queda **publicado** (no borrador) y contiene `.exe` + `latest.yml` y `.dmg` + `latest-mac.yml`.
- [ ] El paso de verificación falla cuando falta el release o los metadatos del updater.
- [ ] `releases/latest/download/latest.yml` responde `200`.
- [ ] Los instaladores arrancan la app (smoke) en cada plataforma.
- [ ] El auto-updater detecta la versión publicada.
- [ ] `doc/release.md` creado y sin el paso de publicación manual.
- [ ] `package.json` y `package-lock.json` comparten la misma `version` y coinciden con el tag.
