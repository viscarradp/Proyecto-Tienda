# 0014 — El bot como agente con herramientas: consulta libre, guardar solo con la dueña

**Estado:** Aceptado · **Fecha:** 2026-11-28 · **Reemplaza en parte:** la regla "flujo controlado por código, no un
agente libre" de [`../domain/bot.md`](../domain/bot.md)

## Contexto

El primer bot de compras (Telegram, 2026-11-26) usaba la IA para una sola cosa: convertir cada mensaje en un borrador
JSON. El código decidía todo el diálogo. Al probarlo por WhatsApp con la dueña en mente aparecieron los límites de ese
diseño:

- No razonaba sobre la conversación. Un "Hola" se trataba como compra ("Total $0.00"), y una conversación vieja dejaba
  al bot "en modo compra": "Quiero agregar un nuevo producto" recibía la ayuda de compras aunque la IA había detectado
  que no era una compra.
- No consultaba la base. No podía decir "ese producto ya existe" ni contestar "¿cuántas cocas me quedan?".
- Los textos fijos y los modos hacían que se sintiera rígido. La meta del proyecto es que la tienda no abandone el
  sistema por frustración.

El usuario pidió un asistente: un agente de IA dentro de un chat de WhatsApp. La dueña valida siempre lo que se va a
guardar.

## Decisión

1. **El núcleo del bot es un agente con herramientas.** Con cada mensaje, el modelo recibe el historial reciente, la
   propuesta en curso y el mensaje nuevo. Puede llamar herramientas y responde en lenguaje natural.
2. **Consultar es libre; guardar, no.** Las herramientas de lectura son buscar productos, ver categorías, buscar
   proveedores y ver la caja. El agente las usa sin pedir permiso.

   El agente **no tiene herramientas de escritura**. Solo propone (`proponer_producto`, `proponer_compra`). El código
   valida la propuesta con las mismas reglas de la API y la muestra con su resumen. Únicamente el botón **Sí, guardar**
   escribe, con la huella del borrador, de modo que un botón viejo no guarda. **Deshacer** dura 10 minutos.
3. **Los números los arma el código.** Totales, costos, márgenes y lo que falta salen del resumen que calcula el
   backend, no del texto del modelo, para que un total nunca sea inventado.
4. **Lo instantáneo queda en código:** `/cancelar`, "menú" y todos los botones.
5. **Memoria sin cambios de esquema:** historial y propuesta van en el jsonb de `bot_conversaciones.borrador`.

## Consecuencias

- **El costo y la latencia suben.** Cada mensaje usa de 2 a 4 llamadas al modelo, unos centavos, y tarda de 3 a 10
  segundos ("escribiendo…" en WhatsApp). Con el volumen de una tienda de colonia son centavos al día. Los prompts son
  más cortos porque el catálogo ya no va entero: se consulta con herramientas.
- **El modelo configurado debe soportar herramientas** (`OPENROUTER_MODEL` y el de visión).
- **El riesgo de inyección queda acotado.** El texto de una factura puede intentar manipular al modelo, pero el modelo
  solo puede leer y proponer. Nada se escribe sin el toque de la dueña sobre un resumen calculado por el código.
- **Las pruebas usan una IA falsa con guion** (respuestas con llamadas a herramientas). El comportamiento real depende
  del modelo y se valida a mano en WhatsApp antes de cada despliegue del bot.
- Si en el futuro el agente necesita escribir (cambiar precios, anular), se agrega como **nueva propuesta con
  confirmación**, nunca como herramienta que escribe directo.
