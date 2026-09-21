# Bug — RevOps Helper: imposible convertir una propiedad `string` a `enumeration`

Fecha: 2026-08-26
Reportado por: Iván Uría
Componente: MCP `revops` — gestión de propiedades (`properties_sync` / `properties_apply_change`)
Severidad: alta (bloquea el caso de uso por completo, sin workaround dentro del MCP)

## Resumen

Al cambiar el tipo de una propiedad de `string`/`text` a `enumeration`/`checkbox`,
`properties_sync` genera **dos cambios pendientes independientes** (`update_field_type` y
`update_options`). `properties_apply_change` los aplica en **dos PATCH separados** y HubSpot rechaza
los dos, en cualquier orden, porque exige que tipo y opciones viajen en la **misma** petición.

El cambio queda permanentemente inaplicable desde el MCP.

## Entorno

- Portal: Odilo (Pipedrive → HubSpot), objeto `deals`
- Propiedad: `csm_ulc_main_contact_old`, grupo `pipedrive_old_owners`
- Estado inicial: `type: string`, `fieldType: text`, `options: []`, sin datos en registros
- Estado objetivo: `type: enumeration`, `fieldType: checkbox`, 492 opciones
- Entrada del mapa: `e5a26af4-5552-4c44-9119-b56dc95f2b81` (modo `new`)

## Reproducción

1. `entries_upsert` sobre la entrada existente con la definición nueva
   (`type: enumeration`, `fieldType: checkbox`, `options: [...492]`).
   → Devuelve la entrada actualizada con `hubspotStatus: "missing"` y `pendingChanges: []`.
2. `properties_sync` → `{"updated":6,"divergent":1,"missing":0,"blocked":0,"blockers":[]}`
3. `properties_pending_changes({objectType:"deals"})` → **dos** cambios para la misma entrada:

   | id | operation | payload |
   |---|---|---|
   | `aded7e2b-8332-4ac8-be4d-1565806eb1a3` | `update_field_type` | `{"type":"enumeration","fieldType":"checkbox"}` |
   | `b7873d5c-e225-4777-84dc-b8b616b105e5` | `update_options` | `{"options":[...492]}` |

4. `properties_apply_change({entryId, operation:"update_field_type", environment:"production"})`

   ```
   HubSpot rechazó la petición (datos inválidos):
   Property 'csm_ulc_main_contact_old' of object type '0-3' has no options but options are required!
   ```

5. `properties_apply_change({entryId, operation:"update_options", environment:"production"})`

   ```
   HubSpot rechazó la petición (datos inválidos):
   Property 'csm_ulc_main_contact_old' of object type '0-3' and type 'string' cannot have options.
   ```

Interbloqueo: el paso 4 necesita que las opciones ya estén puestas; el paso 5 necesita que el tipo ya
sea `enumeration`.

## Causa

`update_field_type` y `update_options` se modelan como cambios atómicos independientes. Para
propiedades ya `enumeration` eso funciona (cambiar solo opciones, o solo `select` → `checkbox`), pero
en la transición `string` → `enumeration` HubSpot valida tipo y opciones de forma cruzada en el mismo
PATCH de `/crm/v3/properties/{objectType}/{propertyName}`.

## Corrección propuesta

Cualquiera de las dos:

1. **Fusionar en el apply**: si para una misma entrada hay `update_field_type` + `update_options`
   pendientes, enviarlos en un único PATCH (`type`, `fieldType`, `options` juntos) y marcar los dos
   cambios como aplicados.
2. **Fusionar en el sync**: cuando la divergencia implica pasar de un `type` no enumerado a
   `enumeration`, generar un solo cambio (p. ej. `update_field_type` con `options` en el payload) en
   lugar de dos.

La opción 1 cubre además otros pares de cambios que HubSpot valide de forma cruzada.

### Caso de prueba

Propiedad `string`/`text` sin datos → PATCH a `enumeration`/`checkbox` con N opciones: debe quedar
aplicada en una sola llamada y `properties_sync` posterior debe devolver 0 cambios pendientes.

## Observaciones secundarias

1. **Sin token de sandbox**: `properties_apply_change({environment:"sandbox"})` devuelve
   `{"success":false,"error":"Sin token para el entorno sandbox"}`. El mensaje es correcto, pero
   obliga a probar directamente en producción. Convendría que `revops_guidance` o `mcp_health`
   indicaran qué entornos tienen token antes de intentar aplicar.
2. **`hubspotStatus` tras `entries_upsert`**: la entrada pasa a `"missing"` aunque la propiedad
   existe en HubSpot; solo se corrige tras `properties_sync`. Es coherente con la documentación pero
   induce a pensar que la propiedad no existe.

## Workaround en uso

PATCH único fuera del MCP: `aplicar_csm_ulc_main_contact_old.py` (repo Odilo), que envía `type`,
`fieldType` y `options` en la misma llamada con `HS_API_KEY`.

## Referencias

- `specs/0005-csm-ulc-main-contact-old-a-desplegable.md` (§7.1, §7.2)
