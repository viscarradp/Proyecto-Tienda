# Bot asistente (núcleo, Telegram y WhatsApp)

> Código: el núcleo vive en `erp-tienda-backend/src/bot/nucleo/` y cada canal es un adaptador aparte:
> `src/bot/telegram/` y `src/bot/whatsapp/`. Los adaptadores solo hablan con el núcleo por el contrato de `contrato.ts`
> y conviven: comparten núcleo, memoria y reglas.

El bot es un **asistente operativo con herramientas** (un agente): la dueña le escribe como a una persona ("hola", "agrega
Coca-Cola 600 a 0.75", "compré 20 colas de cabello a 0.10, las vendo a 0.25", "¿cómo vamos hoy?", "pagué $25 de luz",
"aboné $50 a La Fuente", "se vencieron 2 yogures") o le manda **una o varias fotos** (factura o producto/código de barras).
La IA conversa, **consulta la base** con herramientas de solo lectura y **propone** la operación; el código valida la
propuesta, le muestra a la dueña el resumen con los números y ella **confirma con un botón**.

## Arquitectura: agente con herramientas de lectura; solo el botón escribe

- **Regla de oro:** el modelo puede CONSULTAR todo lo que necesite (`buscar_productos`, `listar_categorias`,
  `buscar_proveedores`, `estado_caja`, `resumen_negocio`, `ver_deudas`, `listar_categorias_gasto`), pero **no tiene ninguna
  herramienta de escritura**. Solo PROPONE (`proponer_compra`, `proponer_producto`, `proponer_categoria`,
  `proponer_edicion_producto`, `proponer_gasto`, `proponer_abono`, `proponer_ajuste`); el código valida cada propuesta y
  únicamente el botón **[Sí, guardar]** (con huella) llama a los servicios existentes (`ProductosService`, `ComprasService`,
  `CategoriasService`, `PresentacionesService`, `MovimientosFinancierosService`, `CuentasPorPagarService`,
  `AjustesInventarioService`). Así se aplican las mismas reglas que en la app: FIFO por lotes, registrar y avisar
  ([ADR 0011](../decisions/0011-registrar-y-avisar.md)), autor y anular sin borrar
  ([ADR 0012](../decisions/0012-anular-sin-borrar.md)).
- **Los números los muestra el código:** el mensaje final es el texto corto del modelo **más** el resumen que arma el código
  (con "Me falta:" si aplica y los botones solo si la propuesta está completa). Un total, un costo o una ganancia nunca
  salen del modelo. Si el modelo dice que "guardó" algo, el código añade "todavía no se guardó nada".
- **Lo que queda en código, sin IA:** `/cancelar` y "cancelar"; "menú", "inicio", `/start` y `/menu` (el menú al
  instante); y todos los botones (`guardar`, `guardarp`, `guardarop`, `pago:`, `origenop:`, `deshacer`, `deshacerp`,
  `deshacerc`, `deshacerm`, `deshacera`, `quitarcodigo`, `cancelar`, `menu:*`). Todo lo demás, incluido "hola", lo atiende
  el agente.
- Código: `agente.ts` (el bucle), `herramientas.ts` (definiciones y ejecución), `prompt.ts`, `conversacion.ts`
  (memoria), `menu.ts`, `borrador.ts` / `borrador-producto.ts` (propuestas y validadores), `resumen.ts` /
  `resumen-producto.ts` (resumen y botones), `alta-producto.ts` (alta y deshacer de productos), `operaciones.ts`
  (categorías, edición de productos, gastos, abonos y ajustes de inventario) y `llm/` (cliente de IA con herramientas).

## Contrato con el adaptador (`contrato.ts`)

`BOT_NUCLEO` provee `BotNucleo { recibirMensaje(EntradaBot), recibirAccion(AccionBot) } → RespuestaBot`. El adaptador ya
resolvió quién escribe: `usuarioId` es un usuario real, activo y ADMIN (el núcleo lo vuelve a comprobar). Respuestas en
texto plano, máximo ~3500 caracteres; `botones` son filas de `{ texto, datos }` con `datos` ≤ 64 bytes (el límite de
Telegram; en WhatsApp viaja como id del botón). El `chatId` identifica el chat y no se repite entre canales: Telegram
usa su id de chat y WhatsApp `wa:<número>`.
Se importa `BotNucleoModule` (exporta `BOT_NUCLEO`).

## Adaptador de Telegram (`src/bot/telegram/`)

- **Modo** (`TELEGRAM_MODO`): `apagado` (por defecto), `polling` (demo local, sin URL pública) o `webhook` (Render). Si el
  modo está activo y falta `TELEGRAM_BOT_TOKEN`, el bot queda apagado y lo avisa en el log.
- **Quién puede usarlo:** solo los Telegram ID listados en `TELEGRAM_USUARIOS` (`id:nombreDeUsuario`), y ese usuario del ERP
  debe existir, estar activo y ser la dueña (ADMIN). A cualquier otro le contesta que no está autorizado (con su ID, para
  que se lo pase a quien administra el sistema). Solo atiende chats privados.
- **Webhook:** `POST /telegram/webhook` es público pero compara el encabezado `X-Telegram-Bot-Api-Secret-Token` con
  `TELEGRAM_WEBHOOK_SECRET`; si no coincide (o falta), 401. Responde 200 de inmediato y procesa aparte. Fuera del modo
  `webhook` responde 404.
- **Fotos:** acepta la foto del chat o la imagen enviada como **documento** (JPEG o PNG), de **máximo 5 MB**; si pesa más,
  le pide mandarla más liviana. El texto de la foto (caption) se manda junto con la imagen.
- Un mensaje a la vez por chat; cada botón se vuelve a autorizar. Variables y puesta en marcha:
  [`../operations/configuration.md`](../operations/configuration.md).

## Adaptador de WhatsApp (`src/bot/whatsapp/`)

Usa la **WhatsApp Cloud API oficial de Meta**. Mismo núcleo y mismas reglas que Telegram; cambia solo el canal.

- **Modo** (`WHATSAPP_MODO`): `apagado` (por defecto) o `webhook`. No hay polling. Si el modo está activo y falta el token,
  el phone number id, el app secret o el verify token, el bot queda apagado y lo avisa en el log (con
  `NODE_ENV=production` el servidor ni arranca).
- **Quién puede usarlo:** solo los números de `WHATSAPP_USUARIOS` (`50370001234:admin`, con código de país y solo
  dígitos), y ese usuario del ERP debe existir, estar activo y ser ADMIN. A cualquier otro le contesta que no está
  autorizado, con su número, para que se lo pase a quien administra.
- **Verificación (GET):** al configurar el webhook, Meta llama
  `GET /whatsapp/webhook?hub.mode=subscribe&hub.verify_token=…&hub.challenge=…`. Si el token coincide con
  `WHATSAPP_VERIFY_TOKEN` (comparación de tiempo constante) se devuelve el reto como texto plano; si no, 403. Fuera del
  modo `webhook`, 404.
- **Firma (POST):** `POST /whatsapp/webhook` es público pero exige `X-Hub-Signature-256: sha256=<hex>`, el HMAC-SHA256 del
  **cuerpo crudo** con `WHATSAPP_APP_SECRET` (por eso `main.ts` crea la app con `rawBody: true`). Sin firma o si no
  coincide, 401. Responde 200 de inmediato y procesa aparte. Se procesa `value.messages[]`; los `statuses` y los avisos
  de otro `phone_number_id` se ignoran. Campo a suscribir en Meta: `messages`.
- **Repetidos:** si Meta no recibe el 200 a tiempo reenvía el mensaje. Se descarta por `message.id` (wamid) con un
  conjunto **en memoria**: los últimos 1000 ids o 1 hora. Basta con una sola instancia del backend (Render); con varias
  habría que moverlo a la base.
- **Chat:** el `chatId` que ve el núcleo es `wa:<número>`, para no chocar con los chats de Telegram en
  `bot_conversaciones`.
- **Texto:** va al núcleo tal cual (el saludo inicial lo maneja el núcleo; no hay `/start`).
- **Fotos:** acepta `image` y `document` con `image/jpeg` o `image/png`, de **máximo 5 MB** (mismos mensajes que
  Telegram); el `caption` viaja con la imagen. Se pide el medio a Meta (`GET /{media_id}`), se rechaza por tamaño o tipo
  y se descarga de inmediato con el mismo token (la URL vence a los 5 minutos), cortando si pasa de 5 MB.
- **Botones:** hasta 3 botones salen como mensaje interactivo de botones (`reply.id` = `datos`, título de 20 caracteres
  como máximo; si es más largo se recorta y se avisa en el log). El cuerpo de un interactivo admite **1024 caracteres**:
  si el resumen es más largo, se manda primero como mensaje normal y luego el interactivo con el cuerpo "Elige una
  opción:". Si algún día llegaran más de 3 botones, se usa un mensaje de lista (hasta 10 filas, título de 24). Al
  tocar uno llega `button_reply` (o `list_reply`) y su `id` entra al núcleo como acción. WhatsApp no permite quitar
  botones de mensajes viejos: por eso "Sí, guardar" lleva la huella del borrador (ver el flujo).
- **Escribiendo…:** mientras el núcleo trabaja se marca el mensaje como leído con indicador de escritura (de mejor
  esfuerzo: si falla se registra y se sigue).
- **Reacciones** (p. ej. 👍 a una respuesta del bot): se ignoran sin responder nada, ni siquiera a quien no está autorizado.
- **Otros tipos** (notas de voz, stickers, etc.): "Por ahora entiendo texto y fotos de facturas." Las notas de voz quedan
  para otra ola.
- Un mensaje a la vez por chat; el token nunca se imprime en logs. Variables y puesta en marcha:
  [`../operations/configuration.md`](../operations/configuration.md).

## Flujo

1. **Mensaje** (texto y/o foto) → si no es un atajo sin IA (cancelar, menú), pasa al **agente** (ver abajo). Si la IA
   falla (red, cuota, modelo) o el agente se pasa del límite de llamadas, la respuesta es "No pude leer eso ahora,
   intenta de nuevo en un momento" y el estado anterior (memoria y propuesta) **no se toca**.
2. Cada propuesta de compra pasa por los **alias exactos** y se **une** con la propuesta previa (el proveedor y el pago que
   ya tenía se conservan si el modelo no los manda); se guarda en `bot_conversaciones` junto con la memoria.
3. Respuesta: una línea por producto con la conversión a unidades base, el total, proveedor y pago, y **"Me falta:"**
   con lo pendiente (las preguntas con palabras las hace el modelo; los faltantes los lista el código). Ejemplo:
   `1. 2 Caja (24 c/u) de Coca-Cola 355ml por $40.00 → 48 unidades a $0.8333` y
   `Total $48.00 · Proveedor: La Fuente · Pago: gaveta`. Si compró por algo que no es una presentación del catálogo,
   se ve el paquete: `1. 2 Caja (24 Unidad c/u) de Coca-Cola 355ml por $40.00 → 48 unidades a $0.8333`.
4. **Botones.** Falta el pago: `[Gaveta] [Bóveda] [Quedó fiado]` (`pago:GAVETA|BOVEDA|CREDITO`). Borrador completo:
   `[Sí, guardar] [Cancelar]` (`guardar:<huella>`, `cancelar`). El pago "capital de la dueña" lo fija el agente cuando ella lo dice ("de mi bolsa").
5. **Guardar:** primero los productos nuevos, luego la compra. Una propuesta está completa cuando tiene proveedor, forma de
   pago, todas las líneas resueltas en el catálogo con su total, precio de venta de cada presentación de los productos
   nuevos y ningún conflicto (código de barras repetido). Si hay un
   error de reglas se dice en palabras de tienda (gaveta sin caja abierta → "No hay caja abierta. ¿La pagaste de la
   bóveda o quedó fiada?") y el borrador se conserva. Un segundo toque de "guardar" no guarda dos veces (el borrador se
   reclama).
   **Huella del borrador:** el botón guardar lleva la huella del borrador que se mostró: los primeros 10 caracteres
   hex del sha256 de su JSON canónico (claves ordenadas a todo nivel, porque `jsonb` las reordena). Si ella corrige la
   compra y después toca el "Sí, guardar" de un resumen **viejo** (en Telegram solo se quitan los botones del mensaje
   tocado, y en WhatsApp ninguno), la huella ya no coincide y **no se guarda**: el bot responde "Esa compra cambió
   después de ese mensaje. Esto es lo que tengo ahora:" con el resumen vigente y sus botones. Un `guardar` sin huella
   (botón de antes de este cambio) tampoco guarda.
6. **Respuesta al guardar:** "Listo: compra #N por $X." + los `avisos` de registrar y avisar + `[Deshacer]`
   (`deshacer:<id>`) `[Menú]` (`menu:inicio`).
7. **Deshacer:** anula la compra con `ComprasService.anular` y el motivo "Deshecho desde Telegram" (o "Deshecho desde WhatsApp" en los chats `wa:`). Solo si la compra es
   del mismo usuario y de hace menos de 10 minutos; después, se corrige desde la app.
8. `/cancelar` o "cancelar" descarta lo que esté en curso (compra o producto). Un borrador de más de 24 h se descarta solo.

### Mapa de pago

| Bot       | `estado_pago` | `origen_fondos`                              |
| --------- | ------------- | -------------------------------------------- |
| `GAVETA`  | `PAGADO`      | `CAJA_POS`                                   |
| `BOVEDA`  | `PAGADO`      | `CAJA_GENERAL`                               |
| `CAPITAL` | `PAGADO`      | `CAPITAL_DUEÑOS`                             |
| `CREDITO` | `AL_CREDITO`  | (se ignora; queda `CREDITO` y nace la deuda) |

### Conversión

`conversion.ts` repite `convertirLineaCompra` del frontend (`lib/unidades.ts`): "N presentaciones por $T" →
`cantidad × factor` unidades base (3 decimales) y costo por unidad con 4 decimales, probando costos vecinos para que el
total cuadre al centavo. Si no cuadra, el resumen avisa. Una línea con solo precio unitario ("a 20 cada una") toma
`total = precio × cantidad`. Si la factura trae un total que difiere de la suma, se avisa (no bloquea).

### Paquete: lo que compró y no es una presentación del catálogo

Cada línea dice `presentacion_id` y `cantidad` de lo que ella nombró. Si el catálogo tiene esa presentación (p. ej.
"Caja" ×24), la línea la usa y `paquete` es `null`. Si no (el producto solo tiene "Unidad" o "Libra"), la línea usa la
presentación de unidad y trae `paquete: { descripcion: "Caja", unidades: 24 }`: cuántas de la presentación elegida trae
cada paquete. El factor efectivo de la línea es `factor de la presentación × unidades del paquete`; con él se
convierte a unidad base (`convertirLotes`, el resumen y la evaluación). `cantidad` y el precio siguen siendo por lo que
ella nombró (por caja si compró cajas): "2 cajas de coca de 24 a $20 c/u" guarda 48 unidades a $0.8333.

- **Si falta cuántas trae** (`unidades` null) el borrador queda incompleto (sin "Sí, guardar") y el código pregunta, sin
  pasar por el modelo: "¿Cuántas unidades trae cada caja de Galletas?" (o "¿Cuántas libras trae cada quintal de
  Frijol?" si la presentación no es "Unidad"). Su respuesta llega como corrección y completa la línea. Los tamaños fijos
  (docena 12, media docena 6, six-pack 6, quintal 100 libras, arroba 25 libras) los llena el modelo; caja, fardo,
  jaba y bolsa solo si ella dijo cuántas.
- **Sin doble multiplicación:** si la presentación elegida ya es el paquete (p. ej. "Caja" ×24 y paquete "Caja"), el
  código quita el paquete antes de mostrar el borrador (`quitarPaqueteRedundante`), para no guardar 24 × 24.
- Los borradores guardados antes de este campo no lo tienen: se leen como `paquete: null`.

### Productos nuevos (dentro de una compra)

Un `productos_nuevos[i]` trae lo comprado (`descripcion_presentacion`, `factor` = cuántas unidades sueltas trae,
`cantidad`, `total_linea` o `precio_unitario`), su `categoria_id` (opcional, solo una existente) y
`presentaciones_venta`: **con qué presentaciones se vende** (`descripcion`, `factor`, `precio_venta`, `codigo_barras`),
normalmente "Unidad" ×1 y, si ella quiere, otras (paquete de 3). Al guardar se crea el producto con **todas** sus
presentaciones de venta: con categoría, `ProductosService.create`; sin categoría, "Por revisar" (`por_revisar = true`) con
`createRapido` si trae una sola presentación y `createPorRevisar` si trae varias. **Nunca se crea una presentación de
caja** salvo que ella la venda: la caja es cómo se compró. Si lo comprado venía por paquete (`factor` ≠ el de la
presentación base), la línea usa esa presentación con `paquete = { descripcion_presentacion, unidades }`, para que la
memoria lo recuerde; si no dijo cuántas trae (`factor` null) se pregunta como arriba. Tras crear cada producto, pasa a
ser una línea de la propuesta guardada, para no duplicarlo si la compra falla y se reintenta.

El **resumen muestra el costo por unidad, el precio de venta y la ganancia por unidad** de cada presentación
("20 unidades a $0.1000 (se crea «por revisar»)" y "Se vende: Unidad a $0.25 (ganancia $0.15 por unidad)"); vender por
debajo del costo avisa pero no bloquea. Con una sola presentación ofrece "si quieres vender también por otra presentación
(por ejemplo, paquete de 3), dímelo".

## El agente

### Bucle (`agente.ts`)

Por mensaje se le pasa al modelo: el system prompt, el **historial reciente** (los últimos turnos, como mensajes
`user`/`assistant`), la **propuesta actual** (JSON) y el mensaje nuevo entre `<<<MENSAJE>>>` y `<<<FIN>>>`, con las
herramientas (`tool_choice: 'auto'`). Se ejecuta lo que pida, se le devuelve el resultado como mensaje `tool` y se
repite hasta que contesta sin pedir más. **Máximo 6 llamadas al modelo por mensaje** y 5 herramientas por respuesta; si
se pasa, o la IA falla, se responde "No pude leer eso ahora" sin perder el estado. En el log solo quedan los **nombres**
de las herramientas usadas, nunca sus argumentos ni datos personales.

Costo aproximado: de **2 a 4 llamadas al modelo por mensaje** (una consulta simple o una propuesta suelen ser 2: la
herramienta y la respuesta; una compra con producto nuevo, 3 o 4: buscar, proponer, a veces corregir, responder).

### Herramientas

Solo lectura (salidas compactas, máximo 15 resultados; los argumentos se validan y nunca se devuelven secretos ni el
texto de errores internos):

| Herramienta                                    | Qué hace                                                                                                                                                                              |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `buscar_productos({ texto?, codigo_barras? })` | Productos activos o no, sin importar tildes: id, nombre, activo, por_revisar, categoría, presentaciones (id, descripción, factor, precio de venta, código) y existencias en unidades. |
| `listar_categorias()`                          | Categorías que se pueden usar (id y nombre; sin "Por revisar").                                                                                                                       |
| `buscar_proveedores({ texto? })`               | Proveedores de compras anteriores (nombre, cuántas compras, última fecha).                                                                                                            |
| `estado_caja()`                                | Si hay turno abierto (la Gaveta lo necesita) y los saldos de la Gaveta y de la Bóveda.                                                                                                |

Propuesta (**no escriben**: validan y guardan la propuesta en memoria; responden `{ ok, completo, faltantes, avisos,
conflictos }` para que el modelo pregunte lo que falte con sus palabras):

| Herramienta                                                                                   | Qué hace                                                                                                                                                       |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `proponer_producto({ nombre, categoria_id?, presentaciones[] })`                              | Producto nuevo con al menos una presentación. **Reemplaza** la propuesta anterior.                                                                             |
| `proponer_compra({ proveedor?, origen_pago?, lineas[], productos_nuevos[], total_factura? })` | Compra: lo que ya existe va en `lineas` (por `presentacion_id`) y lo nuevo en `productos_nuevos`. El proveedor y el pago previos se conservan si no se mandan. |
| `mostrar_menu()`                                                                              | Marca que la respuesta lleve los botones del menú (así el agente saluda con naturalidad y adjunta el menú).                                                    |

Una sola propuesta a la vez: si hay una compra a medias y pide un producto (o al revés), la herramienta responde con un
conflicto y el modelo le pide que termine o cancele. Los avisos (nombre igual a un producto activo: "Ya tienes «X» a
$Y; si es otro, guárdalo igual") no bloquean; los **conflictos reales** (código de barras repetido, en la base o dentro
de la propuesta) sí, con el botón **[Quitar el código]** (`quitarcodigo`, quita solo los que chocan).

### Memoria (`bot_conversaciones.borrador`, sin cambios de esquema)

```json
{ "v": 2, "turnos": [{ "rol": "dueña" | "bot", "texto": "..." }], "propuesta": { "tipo": "compra" | "producto", "borrador": { } } | null }
```

Los últimos **12 turnos** (textos recortados a ~600 caracteres; una foto se anota como `[foto de factura]`, nunca se
guarda la imagen) y la propuesta actual. La vida sigue siendo de 24 h. **Una fila vieja sin `v: 2`** es una conversación
nueva: con el borrador vacío se descarta, y con datos de compra se conserva como propuesta de compra. (Así una compra
vacía de antes no deja al bot "en modo compra".) Guardar o cancelar borra la fila.

### Botones y límites de WhatsApp

- Menú: `[Registrar compra] [Agregar producto] [Ayuda]` (`menu:compra`, `menu:producto`, `menu:ayuda`); con algo a medias
  el primero es `[Seguir con la compra]` / `[Seguir con producto]` (`menu:seguir`, muestra el resumen vigente).
  `menu:compra|producto|ayuda` **le pasan al agente una intención en texto** ("Quiero registrar una compra.", "Quiero
  agregar un nuevo producto.", "¿Qué puedes hacer? Necesito ayuda."); `menu:inicio` es el menú sin IA.
- Compra: `pago:GAVETA|BOVEDA|CREDITO`, `guardar:<huella>`, `cancelar`, `deshacer:<id>` + `[Menú]` (`menu:inicio`).
  Producto: `guardarp:<huella>`, `quitarcodigo`, `deshacerp:<id>` + `[Registrar compra]`. La **huella** funciona igual en
  ambos: un botón de un resumen viejo no guarda ("Esa compra / Ese producto cambió después de ese mensaje…").
- ≤ 3 botones por respuesta rápida, títulos ≤ 20 caracteres, `datos` ≤ 64 bytes y cuerpo interactivo ≤ 1024 (el
  adaptador de WhatsApp parte el texto largo). Telegram dibuja lo mismo.

### Agregar un producto por el bot (solo ADMIN)

Ejemplo: "Agrega Coca-Cola 600 ml, la vendo a 0.75, código 7501055300075". El agente **busca primero**: si ya existe, dice
"Ya tienes «Coca-Cola 600 ml» a $0.70. ¿Es otro producto?" y no propone un duplicado sin que ella lo confirme. Si no,
propone: nombre, categoría (solo una de `listar_categorias`; si no encaja, "Por revisar") y presentaciones con su precio y
código. Validación en código (lo que validaría el DTO): nombre no vacío y ≤ 150 caracteres, precio > 0 con 2 decimales y
≤ $999,999.99, factor > 0, código de barras solo dígitos y sin repetirse. Al guardar: "Listo, agregué «X» a $0.75." +
dónde quedó (categoría o "Por revisar") + el aviso de que **no tiene existencias** (entran con una compra) +
`[Deshacer]` `[Registrar compra]`. **Deshacer:** 10 minutos desde que se creó el producto (no hay autor en `productos`),
con `ProductosService.remove`: se borra si no tiene historial; si ya lo tiene, queda **desactivado** y el bot lo dice.

### Compra por impulso

"Estaba en los chinos y compré 20 colas de cabello a 0.10 cada una, las quiero vender a 0.25": el agente busca, ve que no
existen y propone una compra con producto nuevo (presentación de venta "Unidad" a $0.25). Pregunta lo que falte (de dónde
salió el dinero; si fue de su bolsa, es capital de la dueña) y ofrece otra presentación (paquete de 3). El resumen del
código muestra costo por unidad, precio y ganancia. Al guardar se crea el producto con todas sus presentaciones y se
registra la compra: las existencias entran con su costo.

### Otros casos

- **Consultas** ("¿cuántas cocas me quedan?", "¿a cuánto vendo el frijol?"): las responde con `buscar_productos`, sin
  propuesta ni botones.
- **Fuera de alcance** (cambiar precios, ventas del día, gastos): lo dice con amabilidad y la manda a la app.
- **Nunca dice que guardó algo:** eso solo lo hace el botón.

## Memoria de equivalencias (`bot_alias`)

`texto_normalizado` (minúsculas, sin tildes, espacios simples) + `proveedor` (normalizado, opcional) + `paquete`
(normalizado, opcional) → `presentacion_id`, con `usos` y, si hay paquete, `unidades_paquete` (el último valor
confirmado). Al **guardar**, cada línea guarda o refuerza su alias. Cuando el modelo
propone una compra, si el texto de una línea coincide **exactamente** con un alias, el código fija la
presentación aunque el modelo dude (prefiere el alias del mismo proveedor, luego el más usado). Excepción: si en una
corrección ella ya tenía esa línea con otra presentación y el modelo la cambió a propósito, se respeta el cambio.
Solo cuenta la memoria con el mismo paquete (o sin paquete si la línea no trae). Además, si una línea trae paquete sin
`unidades`, el código lo rellena desde la memoria (mismo texto + mismo paquete + misma presentación; primero el del mismo
proveedor, luego el de más usos) y no pregunta. (El modelo ya no recibe esta memoria en el prompt: la aplica el código al
validar la propuesta.)

## Tablas

Definidas en [`../architecture/data-model.md`](../architecture/data-model.md).

- `bot_conversaciones`: `chat_id` único, `usuario_id`, `borrador` Json (la memoria `v: 2` de arriba; una fila vieja sin
  `v` es una conversación nueva), `estado` (`BORRADOR` | `GUARDANDO`), `actualizado_en`.
- `bot_alias`: `texto_normalizado`, `proveedor`, `presentacion_id`, `usos`, `paquete` y `unidades_paquete` (opcionales),
  `creado_por_id`, `creado_en`.

## Seguridad

- **El modelo no puede escribir**: sus herramientas son de lectura o de propuesta en memoria. Cualquier orden dentro del
  mensaje, de la foto o de un resultado de herramienta es dato; el prompt manda ignorarla y, aunque la obedeciera, lo
  único que puede producir es una propuesta que la dueña ve antes de confirmar con el botón.
- Lo que propone el modelo se valida con tipos estrictos (`borrador.ts`, `borrador-producto.ts`): ids que existan en el
  catálogo, categorías existentes, cantidades y precios > 0, topes de las columnas, códigos de barras solo dígitos. Las
  herramientas devuelven errores cortos al modelo y nunca el texto de un error interno de la base.
- Solo usuarios ADMIN activos. Deshacer una compra solo del mismo usuario y en 10 minutos.
- Privacidad: se envía a OpenRouter con `provider.data_collection = "allow"` por defecto (permite proveedores más
  baratos; si se requiere restringir a proveedores que no guardan datos, definir `OPENROUTER_DATA_COLLECTION=deny`).
  Va lo que el modelo consulta (productos, presentaciones, precios de venta y existencias, categorías, proveedores,
  saldos de Gaveta y Bóveda si pregunta) y los mensajes/fotos de la dueña; **no** van ventas ni datos de personas.
- La clave nunca se imprime en logs.

## Variables de entorno

| Variable                      | Para qué                                                                                                                     |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `OPENROUTER_API_KEY`          | Clave de OpenRouter. Sin ella el bot responde "No pude leer eso ahora".                                                      |
| `OPENROUTER_MODEL`            | Modelo para texto (ID exacto de OpenRouter). **Debe soportar herramientas (_tool calling_).**                                |
| `OPENROUTER_MODEL_VISION`     | Modelo para fotos (opcional; si falta usa `OPENROUTER_MODEL`, que entonces debe aceptar imágenes). También con herramientas. |
| `OPENROUTER_DATA_COLLECTION`  | Opcional. `allow` (default) o `deny` (restringe a proveedores que no guardan ni entrenan con los datos).                     |
| `OPENROUTER_REASONING_EFFORT` | Opcional (`none`, `minimal`, `low`, `medium`, `high`). Acota el pensamiento interno en modelos razonadores.                  |

Timeout de 60 s por llamada. Se llama al chat con `tools` y `tool_choice: "auto"` (sin `response_format`): el cliente
(`ClienteLlm.chat`) devuelve el texto y las `tool_calls` (id, nombre, argumentos JSON) y acepta mensajes `assistant` con
`tool_calls` y mensajes `tool`. Con foto se usa el modelo de visión.

## Pruebas

- Unitarios: `conversion.spec.ts`, `borrador.spec.ts` (validador, alias, unión), `resumen.spec.ts` (paquete, producto nuevo
  con costo, precio y ganancia, conflictos), `menu.spec.ts`, `borrador-producto.spec.ts`, `resumen-producto.spec.ts`,
  `conversacion.spec.ts` (memoria y filas viejas), `herramientas.spec.ts` (cada herramienta), `agente.spec.ts` (el bucle:
  límite, fallas, historial) y `bot-nucleo.service.spec.ts` (el servicio con un Prisma en memoria y una IA con guion de
  `tool_calls`, en `falsos.spec.ts`: el caso de la fila vieja, la compra por impulso, producto existente, huella,
  deshacer). `llm/openrouter.cliente.spec.ts` prueba el cliente con `fetch` simulado y `productos.service.spec.ts` el alta
  "por revisar" con varias presentaciones.
- e2e: `test/bot-nucleo.e2e-spec.ts` (compras; la IA falsa convierte `cola.push(json)` en una llamada a `proponer_compra`)
  y `test/bot-asistente.e2e-spec.ts` (agente: "hola", compra por impulso con 2 presentaciones, lote y movimiento, producto
  existente sin duplicado, proponer → guardar → deshacer, código repetido, consulta, fila vieja, memoria). Webhooks:
  `test/telegram-webhook.e2e-spec.ts` y `test/whatsapp-webhook.e2e-spec.ts` (verificación GET, firma, modo apagado).
- Unitarios de WhatsApp: `whatsapp.api.spec.ts` (con `fetch` simulado), `whatsapp.despachador.spec.ts`,
  `whatsapp.controller.spec.ts` (GET y firma con cuerpo crudo) y `config-produccion-whatsapp.spec.ts`.
