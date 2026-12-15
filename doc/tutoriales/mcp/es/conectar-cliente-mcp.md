# Conectar un cliente MCP (Claude Desktop) a la app

**Prerrequisitos:** tener un proyecto creado y abierto en la app.
**Tiempo estimado:** 3 minutos.

## Pasos

1. Abre tu proyecto en la app.
2. En el menú lateral, pulsa **Configuración**.
3. En la sección de conectores, pulsa **API / MCP**.
4. Activa el interruptor **Servidor MCP**. El estado pasará a **Servidor MCP activo** y se mostrará el **Puerto** (por defecto, 3741).
5. Pulsa **Copiar configuración** para copiar el snippet listo para tu cliente MCP.
6. Pega el snippet en el fichero de configuración de tu cliente (por ejemplo, el `claude_desktop_config.json` de Claude Desktop) y reinícialo.

> **Por qué `mcp-remote`:** Claude Desktop solo admite servidores **stdio** en su fichero de configuración (no acepta `url`/`headers`). El snippet usa `npx mcp-remote` como puente local hacia el servidor SSE de la app, con el token en `env`. Requiere tener **Node.js/npx** instalado. Alternativa sin fichero: añadir el servidor remoto desde **Settings > Connectors** de Claude Desktop con la URL `http://127.0.0.1:3741/sse` y la cabecera `x-api-key`.

## Resultado esperado

- El cliente MCP se conecta al servidor local y lista las **tools disponibles**.
- En la pantalla **API / MCP** verás el listado de tools que el cliente puede usar (de inicio, al menos `mcp_health`, que confirma la conexión y el proyecto activo).

## El token de acceso

El servidor exige un **token de acceso** que viaja en la cabecera `x-api-key`. El snippet ya lo incluye. Puedes mostrarlo u ocultarlo con el icono del ojo, copiarlo, o pulsar **Regenerar** para crear uno nuevo.

> Al regenerar el token, el anterior deja de funcionar de inmediato. Tendrás que volver a copiar la configuración en tu cliente.

## Cambiar de proyecto o de entorno desde el cliente MCP

Puedes pedir al cliente MCP que cambie el proyecto activo o el entorno de HubSpot (producción o sandbox), por ejemplo: «cambia al proyecto Alfa» o «pasa a sandbox».

1. El cliente consulta los proyectos disponibles y su entorno activo.
2. Al cambiar de proyecto, la app abre ese proyecto en la misma sección en la que estabas y muestra un aviso.
3. Al cambiar de entorno, la barra superior y las pantallas abiertas se actualizan y se muestra un aviso.

> El cambio afecta a toda la app: lo que ves en pantalla y lo que usan otros clientes MCP conectados.

- Para pasar a **producción**, el cliente debe pedirte confirmación expresa antes de hacerlo.
- Solo se puede activar un entorno que ya tenga su token configurado en **Config > HubSpot**.
- Si tenías cambios sin actualizar en Drive, la app no te pregunta al cambiar de proyecto desde el cliente MCP; los cambios se conservan y Drive se actualiza al volver a abrir ese proyecto.

## Preguntas frecuentes

**¿El servidor está expuesto en mi red?** No. Escucha únicamente en `127.0.0.1` (tu propio equipo); no es accesible desde otros dispositivos.

**¿Qué proyecto ven las tools?** El proyecto activo en la app. Las tools no acceden a otros proyectos.

**¿Tengo que dejar la app abierta?** Sí. El servidor MCP corre dentro de la app; si la cierras, el cliente perderá la conexión. Si dejas el servidor activado, se vuelve a arrancar solo la próxima vez que abras la app.

**¿Cómo lo apago?** Desactiva el interruptor **Servidor MCP** en la misma pantalla.
