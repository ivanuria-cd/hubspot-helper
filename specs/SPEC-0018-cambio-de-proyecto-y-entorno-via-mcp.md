# SPEC-0018 — Cambio de Proyecto y Entorno vía MCP

**Estado:** IMPLEMENTADO (2026-12-15) — validado el mismo día (D1–D9 y §8); verificación en máquina pendiente
**Branch:** feat/spec-0018-contexto-mcp
**Fecha:** 2026-12-15
**Depende de:** SPEC-0002 (proyectos, shell store, router), SPEC-0003 (entornos production/sandbox), SPEC-0005 (registry MCP, gate de guía §15.12)

---

## 1. Objetivo

Permitir que un cliente MCP consulte y cambie el **proyecto activo** y el **entorno de HubSpot activo** (production /
sandbox) de RevOpsHelper, manteniendo la interfaz de la app sincronizada con el cambio.

Hoy el proyecto activo del MCP es una variable local de `src/main/index.ts` que solo cambia desde la UI
(`projects:set-active`), y el entorno solo desde el selector de la `TopBar` (`hubspot:set-environment`).

---

## 2. Contexto y decisiones de diseño

| #   | Decisión                     | Propuesta                                                                                                                                                                                              |
| --- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D1  | Dónde vive                   | SPEC nuevo (transversal a SPEC-0002 y SPEC-0003). SPEC-0005 no registra tools de negocio. `featureKey: 'context'`.                                                                                     |
| D2  | Fuente de verdad             | El proceso main. Nuevo módulo `active-context` sustituye la variable local `activeProjectId` de `index.ts`; lo usan IPC y MCP.                                                                         |
| D3  | Alcance del cambio           | El contexto es **global al proceso**: un cambio desde MCP afecta a todas las sesiones MCP y a la UI. Se documenta en la guía.                                                                          |
| D4  | La UI sigue al MCP           | Main emite `context:changed` al renderer; la UI navega al proyecto nuevo / actualiza el entorno y muestra un snackbar.                                                                                 |
| D5  | Guardia de Drive             | La navegación originada por MCP **no** pasa por `DriveDirtyGuard`: el estado local persiste y `gdriveRefreshProject` (SPEC-0004 §19) reconcilia al reabrir el proyecto. A verificar en implementación. |
| D6  | Identificación del proyecto  | `projectId` exacto o `name` exacto (trim, sin distinguir mayúsculas). Ambigüedad o ausencia → error con candidatos.                                                                                    |
| D7  | Paso a producción            | Requiere `confirmProduction: true`; sin él se devuelve bloqueo estructurado sin cambiar nada.                                                                                                          |
| D8  | Gate de guía (SPEC-0005 §15) | `hubspot_set_environment` lleva `requiresGuidance: true`. `projects_set_active` no (no escribe en HubSpot/Drive; el proyecto nuevo tiene su propio acuse).                                             |
| D9  | Solo entornos configurados   | No se puede activar un entorno sin token guardado para el proyecto activo.                                                                                                                             |

---

## 3. Interfaz de usuario

Sin pantallas nuevas.

- Snackbar `info` al recibir un cambio originado por MCP:
  - `mcp.contextChanged.project` — «El cliente MCP ha cambiado al proyecto {{name}}».
  - `mcp.contextChanged.environment` — «El cliente MCP ha cambiado el entorno de HubSpot a {{environment}}».
- Cambio de proyecto: si la ruta actual es `/project/<id>/<resto>`, navega a `/project/<nuevoId>/<resto>`; desde la
  bienvenida (`/`), navega a `/project/<nuevoId>`. Se usa `router.navigate(..., { state: { fromMcp: true } })`.
- Cambio de entorno: si el `projectId` del evento es el proyecto abierto, `setHubspotEnvironment(env)`; las pantallas
  recargan vía `useHubspotEnvironmentChange` (SPEC-0003 §16). Si no coincide, se ignora.

---

## 4. Modelo de datos / contratos

### 4.1 `src/main/active-context.ts` (nuevo)

```ts
export type ContextChangeOrigin = 'ui' | 'mcp';

export interface ActiveContext {
  getProjectId(): string;
  setProject(project: { id: string; name: string }, origin: ContextChangeOrigin): void;
  notifyEnvironment(
    projectId: string,
    environment: HubSpotEnvironment,
    origin: ContextChangeOrigin,
  ): void;
  onChange(
    listener: (event: ContextChangedEvent & { origin: ContextChangeOrigin }) => void,
  ): () => void;
}
```

- Valor inicial: el proyecto con `lastOpenedAt` más reciente (comportamiento actual).
- `setProject` recibe el proyecto (no solo el id) porque el evento lleva `projectName`.
- Con origen `ui` y el mismo id no emite. Con origen `mcp` emite siempre, para que la UI abra el proyecto aunque
  esté en la bienvenida; la UI ignora el evento si ya está en ese proyecto.
- `ipc/projects.ts`: `onActiveProjectChanged` recibe el `Project` y se llama **después** de `projects.setActive`
  (antes se fijaba el id aunque el proyecto no existiera).

### 4.2 Canal IPC main → renderer

| Canal             | Payload                                                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `context:changed` | `ContextChangedEvent = { kind: 'project'; projectId: string; projectName: string } \| { kind: 'environment'; projectId: string; environment: HubSpotEnvironment }` |

- Solo se emite con `origin: 'mcp'` (la UI ya conoce sus propios cambios).
- Preload: `onContextChanged(callback) => unsubscribe`, mismo patrón que `onUpdaterStatus`.

### 4.3 Tools MCP (`featureKey: 'context'`)

| Tool                      | Gate | Input                                                                     | Output                                                                 |
| ------------------------- | ---- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `projects_list`           | no   | `{}`                                                                      | `{ activeProjectId, projects: ProjectSummary[] }`                      |
| `projects_set_active`     | no   | `{ projectId?: string; name?: string }` (exactamente uno)                 | `{ changed, project: ProjectSummary, guidanceAcknowledged: boolean }`  |
| `hubspot_get_environment` | no   | `{}`                                                                      | `{ projectId, activeEnvironment \| null, environments: EnvSummary[] }` |
| `hubspot_set_environment` | sí   | `{ environment: 'production' \| 'sandbox'; confirmProduction?: boolean }` | `{ changed, previous, environment, portalId, portalName }`             |

```ts
interface EnvSummary {
  environment: HubSpotEnvironment;
  portalId: number;
  portalName: string;
}
interface ProjectSummary {
  id: string;
  name: string;
  description?: string;
  lastOpenedAt: string;
  active: boolean;
  hubspot: { activeEnvironment: HubSpotEnvironment | null; environments: EnvSummary[] };
}
```

Errores y bloqueos:

- `projects_set_active`: ningún argumento o ambos → error de validación; sin coincidencia → error con lista
  `{ id, name }`; varias coincidencias por nombre → error con candidatos.
- `hubspot_set_environment`:
  - sin proyecto activo o sin configuración HubSpot → error;
  - entorno sin token → error «Sin token para el entorno X; configúralo en la app»;
  - `production` sin `confirmProduction: true` → `{ blocked: true, reason: 'production-confirmation-required',
message, next: 'hubspot_set_environment' }`;
  - mismo entorno que el activo → `{ changed: false }`, sin evento.

Efectos:

- `projects_set_active`: `projects.setActive(id)` (persiste `lastOpenedAt`, así sobrevive al reinicio) +
  `activeContext.setProjectId(id, 'mcp')`.
- `hubspot_set_environment`: `hubspot.setEnvironment(...)` + `activeContext.notifyEnvironment(..., 'mcp')`.
- `guidanceAcknowledged` informa si el proyecto nuevo ya tiene acuse (SPEC-0005 §15.12); el servicio MCP expone
  `hasGuidance(projectId)` de solo lectura.

### 4.4 Sección de guía (`guidanceRegistry`, `featureKey: 'context'`)

Texto para el LLM (castellano literal, SPEC-0005 §15.4):

- El proyecto y el entorno activos son globales: afectan a la app y a cualquier otra sesión MCP.
- Antes de cualquier escritura, comprobar proyecto y entorno con `projects_list` / `hubspot_get_environment`.
- Pasar a `production` exige `confirmProduction: true` y confirmación previa del usuario.
- Tras cambiar de proyecto, el gate de guía se rearma si ese proyecto no tiene acuse.

---

## 5. Implementación — tareas atómicas

1. `src/main/active-context.ts` + `active-context.spec.ts`.
2. `index.ts`: sustituir `activeProjectId` por `activeContext`; `contextProvider` lee de él; suscripción que envía
   `context:changed` a `mainWindow.webContents` para `origin: 'mcp'`.
3. `ipc/projects.ts`: `onActiveProjectChanged` → `activeContext.setProjectId(id, 'ui')`.
4. `mcp/server.ts`: exponer `hasGuidance(projectId)` (solo lectura).
5. `src/main/context/mcp-tools.ts` + `mcp-tools.spec.ts`: las 4 tools y la sección de guía; registro en `index.ts`.
6. `@shared/types/ipc`: canal `contextChanged`, tipo `ContextChangedEvent`, `RevOpsApi.onContextChanged`; preload.
7. Renderer: hook `useMcpContextSync` (`app/hooks/use-mcp-context-sync.ts`), montado en `App.tsx` mediante el
   componente `McpContextSync` dentro de `SnackbarProvider` (usa `router.navigate`, `useShellStore`, `useSnackbar`)
   - `use-mcp-context-sync.spec.tsx`.
8. `DriveDirtyGuard`: el `BlockerFunction` deja pasar `nextLocation.state?.fromMcp === true`.
9. i18n: `mcp.contextChanged.project` / `.environment` en los 7 locales.
10. Docs: tutorial, `src/main/mcp/README.md`, nota en SPEC-0005 §8, tablas de `CLAUDE.md`.

---

## 6. Tests requeridos

- `active-context.spec.ts`: valor inicial; set/get; no emite con el mismo id; `origin` propagado; unsubscribe.
- `context/mcp-tools.spec.ts`:
  - `projects_list`: marca `active`, incluye entornos configurados.
  - `projects_set_active`: por id; por nombre sin distinguir mayúsculas; ambiguo; inexistente; ambos/ningún argumento;
    no-op con el mismo proyecto; persiste `lastOpenedAt`; emite evento; informa `guidanceAcknowledged`.
  - `hubspot_set_environment`: sin config; entorno sin token; `production` sin confirmación bloquea sin cambiar;
    con confirmación cambia; `sandbox` cambia; no-op con el mismo entorno; emite evento; `requiresGuidance === true`.
- `useMcpContextSync.spec.ts`: conserva la sección de la ruta; desde `/` entra al proyecto; actualiza entorno solo
  si coincide el proyecto; muestra snackbar.
- `DriveDirtyGuard.spec.tsx` (nuevo; no existía spec): bloquea la navegación normal con cambios; no bloquea la
  navegación `fromMcp`.
- Integración con `createMcpService.callTool` (en `context/mcp-tools.spec.ts`, en vez de `mcp/integration.spec.ts`):
  tras `projects_set_active` las tools ven el proyecto nuevo; `hubspot_set_environment` queda bloqueado sin acuse.

---

## 7. Scopes / permisos

Ninguno nuevo. `hubspot_set_environment` no llama a HubSpot (usa la configuración local).

---

## 8. Consideraciones de seguridad

- Amplía SPEC-0005 §8: `projects_list` expone `id`, `name`, `description` y portales configurados de **todos** los
  proyectos. Sin tokens ni hashes. El resto de tools sigue operando solo sobre el proyecto activo.
- Servidor solo en `127.0.0.1` con token (sin cambios).
- El paso a producción exige confirmación explícita (D7) y acuse de guía (D8).
- El log registra la tool llamada y el contexto resultante (`projectId`, `environment`), no datos de respuesta.

---

## 9. Documentación de usuario

- `doc/tutoriales/mcp/<locale>/conectar-cliente-mcp.md` (7 locales): nueva sección «Cambiar de proyecto o de
  entorno desde el cliente MCP», con el aviso de que el cambio se refleja en la app.

---

## 10. Criterios de aceptación

- [ ] Desde un cliente MCP se listan los proyectos y se ve cuál está activo y sus entornos.
- [ ] `projects_set_active` cambia el proyecto del MCP y la app navega a él con aviso.
- [ ] `hubspot_set_environment` cambia el entorno; la `TopBar` y las pantallas se actualizan.
- [ ] Pasar a producción sin `confirmProduction` no cambia nada.
- [ ] No se puede activar un entorno sin token.
- [ ] El cambio de proyecto persiste tras reiniciar la app.
- [ ] `typecheck`, `test:unit` y `lint` en verde. Requiere rebuild del MCP.

---

## 11. Estado

IMPLEMENTADO (2026-12-15), pendiente de verificación en máquina.

- D5 verificado por lectura de código: `drive-docs.ts` `isDriveDocStale` marca el doc como desactualizado si
  `lastChangedAt > lastWrittenAt`, y `gdriveRefreshProject` lo reescribe al abrir el proyecto.
- Ficheros nuevos: `src/main/active-context.ts` (+spec), `src/main/context/mcp-tools.ts` (+spec),
  `src/renderer/app/hooks/use-mcp-context-sync.ts` (+spec), `src/renderer/shared/components/DriveDirtyGuard.spec.tsx`.
- Ficheros modificados: `src/main/index.ts`, `src/main/ipc/projects.ts`, `src/main/mcp/server.ts`
  (`hasGuidance`), `src/main/mcp/README.md`, `src/preload/index.ts`, `src/renderer/shared/types/ipc.ts`,
  `src/renderer/app/App.tsx`, `src/renderer/shared/components/DriveDirtyGuard.tsx`, `locales/*/common.json` (7),
  `doc/tutoriales/mcp/*/conectar-cliente-mcp.md` (7), SPEC-0005 §8, `CLAUDE.md`.
- Sandbox: `active-context.spec.ts` (6) y `context/mcp-tools.spec.ts` (17) en verde. Los specs de renderer
  (`use-mcp-context-sync.spec.tsx`, `DriveDirtyGuard.spec.tsx`) no completan en el sandbox por tiempo (jsdom sobre
  la carpeta montada); se ejecutan en la máquina del usuario junto con `typecheck`, `lint` y la suite completa.
