# Bot de WhatsApp: puesta en marcha en Meta

> Paso a paso para conectar el bot de compras a WhatsApp con la **Cloud API oficial de Meta**. Las reglas del bot están
> en [`../domain/bot.md`](../domain/bot.md) y las variables en [`configuration.md`](configuration.md#bot-de-whatsapp-registrar-compras-por-chat).
> Escrito el 2026-11-28; las pantallas de Meta cambian de nombre seguido, así que los menús pueden no llamarse igual.

## Qué número usa el bot

- **El bot necesita un número propio.** La dueña le escribe al bot desde su WhatsApp de siempre, así que el bot no
  puede ser su número.
- **Un número conectado a la Cloud API deja de funcionar en la app de WhatsApp.** Por eso tampoco sirve el número
  personal de quien administra: perdería su WhatsApp. El número personal solo se usa para verificar la cuenta de
  desarrollador de Meta, y eso no lo afecta.
- **Para la demo no hace falta número:** Meta da un número de prueba gratis que solo habla con los números que uno
  registra (fase 1).
- **Para el uso diario, un chip prepago nuevo** (fase 2). Solo tiene que recibir una vez el código por SMS o llamada.
  No se instala WhatsApp con ese número. Hay que recargarlo de vez en cuando para que la compañía no lo reasigne: si
  se pierde, se pierde el número del bot.

## Costo

- Meta cobra por mensaje desde el 1 de octubre de 2026, pero **cada número tiene 1,000 mensajes de servicio gratis al
  mes** (las respuestas del bot cuando ella le escribe). Una compra son unos 3 o 4 mensajes del bot.
- **Sin tarjeta registrada**, Meta entrega esos 1,000 y luego deja de entregar hasta el mes siguiente: no hay cobros
  sorpresa. Si algún día no alcanza, se agrega una tarjeta.
- El bot usa OpenRouter para entender los mensajes; ese costo es aparte y es el mismo que con Telegram.

## Fase 1 — Demo con el número de prueba

1. **OpenRouter.** Si todavía no hay clave, crearla en openrouter.ai (Keys). En Render van `OPENROUTER_API_KEY` y
   `OPENROUTER_MODEL` ([`configuration.md`](configuration.md)).
2. **Cuenta de desarrollador.** Entrar a developers.facebook.com con la cuenta de Facebook de quien administra y
   registrarse como desarrollador.
3. **Crear la app.** "Mis apps" → "Crear app" → caso de uso "Conectarte con tus clientes a través de WhatsApp".
   Nombre, p. ej. "Tienda Bot". En el paso "Negocio" la app pide un **portafolio comercial**: sin uno, "Siguiente"
   queda gris. Si dice "No hay negocios disponibles", tocar "crea uno nuevo" (nombre de la tienda, nombre de quien
   administra y su correo), confirmar el correo que manda Meta y volver al asistente. El portafolio queda **sin
   verificar**, y así sirve para la demo y para un bot que solo contesta a quien le escribe; la verificación del
   negocio no hace falta para esto. Después de crear la app, dos cosas que Meta exige más adelante:
   - **Completar la información del negocio** (business.facebook.com → Configuración del negocio → Información). Con
     el perfil incompleto, un número propio queda en espera y nunca puede enviar.
   - **Aceptar las condiciones para desarrolladores de WhatsApp** en la app → WhatsApp (la primera pantalla las pide).
     Sin eso Meta no deja suscribir el webhook ni registrar un número propio.
4. **Anotar el Phone number ID.** En la app → WhatsApp → "Configuración de la API" aparece el número de prueba con su
   **Phone number ID** (un id largo, no el número).
5. **Destinatarios.** En el campo "Para", agregar el número de la dueña y el de quien administra. A cada uno le llega
   un código por WhatsApp que hay que escribir ahí. El número de prueba solo intercambia mensajes con esta lista.
6. **Probar el envío.** Mandar el mensaje de ejemplo `hello_world` a uno de esos números.
7. **Token permanente.** El token que muestra "Configuración de la API" vence pronto; para Render hace falta uno
   permanente:
   1. business.facebook.com → Configuración del negocio → Usuarios → **Usuarios del sistema** → Agregar, rol
      Administrador.
   2. "Asignar activos": la app (control total) y la cuenta de WhatsApp (control total).
   3. "Generar token": elegir la app, caducidad **Nunca**, permisos `whatsapp_business_messaging` y
      `whatsapp_business_management`.
   4. Copiarlo directo a Render. No pegarlo en chats, documentos ni capturas.
8. **Secreto de la app.** En la app → Configuración de la app → Básica → "Clave secreta de la app" → Mostrar.
9. **Verify token.** Un texto aleatorio de 16 caracteres o más, por ejemplo `openssl rand -hex 24`.
10. **Variables en Render** (servicio Proyecto-Tienda → Environment). Se guardan y Render se reinicia solo:

    | Variable | Valor |
    |---|---|
    | `WHATSAPP_MODO` | `webhook` |
    | `WHATSAPP_TOKEN` | El token del paso 7 |
    | `WHATSAPP_PHONE_NUMBER_ID` | El id del paso 4 |
    | `WHATSAPP_APP_SECRET` | La clave del paso 8 |
    | `WHATSAPP_VERIFY_TOKEN` | El texto del paso 9 |
    | `WHATSAPP_USUARIOS` | `503XXXXXXXX:admin`: número de la dueña con código de país, sin `+` ni espacios, y su usuario del ERP (ADMIN activo) |

11. **Webhook.** En la app → WhatsApp → Configuración → Webhook → Editar:
    - URL de devolución de llamada: `https://proyecto-tienda-nbi6.onrender.com/whatsapp/webhook`
    - Token de verificación: el mismo de `WHATSAPP_VERIFY_TOKEN`.
    - "Verificar y guardar". Render tiene que estar despierto y con las variables ya cargadas; si está dormido, abrir
      antes `https://proyecto-tienda-nbi6.onrender.com/salud` y esperar a que responda.
    - En "Campos del webhook", suscribir **`messages`**.
12. **Prueba.** Desde el número de la dueña, escribirle al número de prueba, por ejemplo: "Compré 2 cajas de coca a 20
    cada una a La Fuente, lo pagué de la gaveta". El bot responde con el resumen y los botones.

## Fase 2 — Número propio

1. **Chip.** Comprar un chip prepago y ponerlo en cualquier celular solo para recibir el código. No instalar WhatsApp
   con ese número (si ya lo tuviera, borrar antes esa cuenta de WhatsApp). Los números prepago se reciclan: si al
   abrir `wa.me/503XXXXXXXX` desde otro WhatsApp aparece una cuenta, es del dueño anterior; hay que instalar WhatsApp
   con el chip, verificarlo y borrar esa cuenta (Ajustes → Cuenta → Eliminar cuenta) antes de registrarlo en Meta.
   Recargar la línea de vez en cuando para que la compañía no la dé de baja.
2. **Agregar el número.** business.facebook.com → WhatsApp Manager → Números de teléfono → Agregar. Nombre visible
   (p. ej. "Tienda …"), categoría y verificación con el código. Meta revisa el nombre visible.
3. **Registrarlo en la Cloud API.** Meta solo lo permite por API, no desde el panel: una llamada a
   `POST /<phone-number-id>/register` con `messaging_product: "whatsapp"` y un **PIN de 6 dígitos** que uno inventa
   (es la verificación en dos pasos). Se puede hacer desde el Explorador de la Graph API con el token del paso 7, o
   con el MCP de Meta (sección siguiente), que también cubre los pasos 2 y 3.
   **Guardar el PIN**: lo pide Meta para cambiar o borrar el número.
4. **Render.** Cambiar `WHATSAPP_PHONE_NUMBER_ID` por el id del número nuevo. Si el usuario del sistema tiene asignada
   la cuenta de WhatsApp, el mismo token sirve.
5. **App en modo "Activo".** Con la app en modo desarrollo, Meta no entrega algunos avisos del webhook. Para pasarla a
   "Activo" usa la URL pública de política de privacidad del frontend (`https://<tu-frontend>/privacidad`).
6. **Contacto.** La dueña guarda el número como "Tienda (bot)".

## Ayuda opcional: el MCP de Meta

Meta publica un servidor MCP oficial, *WhatsApp Business Tools* (beta), con el que un agente como Claude Code lee y
configura la cuenta con la sesión de quien administra:

```bash
claude mcp add --transport http whatsapp-business-tools https://mcp.facebook.com/whatsapp_business_tools
```

Después, `/mcp` → autenticar con la cuenta de Meta y marcar solo el portafolio de la tienda. Sirve para ver qué le falta
a la cuenta (perfil, condiciones, webhook, suscripción, token), registrar el número propio de la fase 2 y suscribir su
cuenta de WhatsApp a la app. **No ve el número de prueba** de la fase 1 (Meta lo excluye a propósito) y el token
permanente se sigue generando a mano en Usuarios del sistema. Los secretos (token, clave de la app, verify token) no
pasan por el agente: se cargan en Meta y en Render a mano.

## Si algo no funciona

| Síntoma | Qué revisar |
|---|---|
| "Verificar y guardar" falla en Meta | Que Render esté despierto, que `WHATSAPP_MODO=webhook` y que el verify token sea idéntico en Meta y en Render. En los logs de Render, un 404 es modo apagado y un 403 es token distinto. |
| Ella escribe y el bot no contesta | Que el campo `messages` esté suscrito; en los logs de Render, un 401 en `/whatsapp/webhook` es `WHATSAPP_APP_SECRET` equivocado. Que el número esté en la lista de destinatarios (fase 1). |
| Contesta "Todavía no estás autorizado" | El número que muestra el mensaje va en `WHATSAPP_USUARIOS`, con el usuario del ERP, que debe ser ADMIN y estar activo. |
| Contesta "No pude leer eso ahora" | Falta o falla la clave de OpenRouter (`OPENROUTER_API_KEY`, `OPENROUTER_MODEL`). |
| Tarda alrededor de un minuto en contestar | Render (plan gratis) estaba dormido. Meta reintenta solo; en horario de tienda la laptop del punto de venta lo mantiene despierto. |
| Dejó de contestar a fin de mes | Se acabaron los 1,000 mensajes gratis del mes y no hay tarjeta. Vuelve el día 1, o se agrega una tarjeta. |
