import { Logger } from '@nestjs/common';
import { Memoria, Propuesta } from './conversacion';
import {
  ContextoHerramientas,
  ejecutarHerramienta,
  HERRAMIENTAS,
} from './herramientas';
import { ClienteLlm, MensajeLlm, ParteLlm } from './llm/cliente-llm';
import { PROMPT_SISTEMA, TEXTO_SOLO_FOTO } from './prompt';

/** Máximo de llamadas al modelo por mensaje de la dueña. */
export const MAX_LLAMADAS_MODELO = 6;
/** Máximo de herramientas que se ejecutan por respuesta del modelo. */
export const MAX_HERRAMIENTAS_POR_RESPUESTA = 5;

/** El agente no llegó a una respuesta final (se pasó del límite de llamadas). */
export class ErrorAgente extends Error {}

export interface EntradaAgente {
  texto: string;
  imagen?: { base64: string; mime: string };
  imagenes?: { base64: string; mime: string }[];
  memoria: Memoria;
}

export interface ResultadoAgente {
  /** Texto del modelo (sin el resumen del código). */
  texto: string;
  propuesta: Propuesta | null;
  /** Propuso algo en este mensaje: se muestra el resumen del código. */
  tocada: boolean;
  mostrarMenu: boolean;
  /** Nombres de las herramientas usadas (solo nombres: sin datos personales). */
  herramientas: string[];
}

const AVISO_NO_GUARDADO =
  'Ojo: todavía no se guardó nada. Solo se guarda cuando tocas «Sí, guardar».';

/** El modelo no guarda, pero si habla como si lo hubiera hecho, el código lo corrige. */
export function sinFalsoGuardado(texto: string): string {
  const dice =
    /(?<![\p{L}])(guard[eé]|registr[eé]|agregu[eé]|anot[eé]|cre[eé])(?![\p{L}])|(?<![\p{L}])ya (est[aá]|qued[oó]) (guardad|registrad|agregad)[oa](?![\p{L}])/iu;
  return dice.test(texto) ? `${texto}\n\n${AVISO_NO_GUARDADO}` : texto;
}

const HERRAMIENTAS_PROPUESTA = new Set([
  'proponer_compra',
  'proponer_producto',
  'proponer_categoria',
  'proponer_edicion_producto',
  'proponer_gasto',
  'proponer_abono',
  'proponer_ajuste',
]);

function bloqueMensaje(
  e: EntradaAgente,
  propuesta: Propuesta | null,
  categorias: string,
): string {
  return [
    `CATEGORÍAS: ${categorias}`,
    '',
    'PROPUESTA ACTUAL:',
    propuesta ? JSON.stringify(propuesta) : '(ninguna)',
    '',
    '<<<MENSAJE>>>',
    (e.texto || TEXTO_SOLO_FOTO).replaceAll('<<<', '').replaceAll('>>>', ''),
    '<<<FIN>>>',
  ].join('\n');
}

function herramientaFueExitosa(contenido: string): boolean {
  try {
    const parsed = JSON.parse(contenido) as { ok?: unknown };
    return parsed.ok === true;
  } catch {
    return false;
  }
}

/**
 * Bucle del agente: system prompt + historial reciente + categorías + propuesta
 * actual + mensaje nuevo, con las herramientas. Ejecuta lo que el modelo pida y
 * repite hasta que contesta sin pedir más herramientas. Las herramientas solo
 * leen o proponen EN MEMORIA (`ctx`); aquí no se escribe nada en la base.
 */
export async function ejecutarAgente(
  llm: ClienteLlm,
  ctx: ContextoHerramientas,
  e: EntradaAgente,
  logger?: Logger,
): Promise<ResultadoAgente> {
  const imagenes = [...(e.imagen ? [e.imagen] : []), ...(e.imagenes ?? [])];
  const bloqueTexto: ParteLlm = {
    type: 'text',
    text: bloqueMensaje(e, ctx.propuesta, ctx.catalogo.categoriasParaPrompt()),
  };
  const partes: ParteLlm[] = [bloqueTexto];
  for (const img of imagenes) {
    partes.push({
      type: 'image_url',
      image_url: { url: `data:${img.mime};base64,${img.base64}` },
    });
  }
  const mensajes: MensajeLlm[] = [
    { role: 'system', content: PROMPT_SISTEMA },
    ...e.memoria.turnos.map(
      (t): MensajeLlm => ({
        role: t.rol === 'dueña' ? 'user' : 'assistant',
        content: t.texto,
      }),
    ),
    { role: 'user', content: partes },
  ];
  const indiceUsuario = mensajes.length - 1;
  let imagenPendiente = imagenes.length > 0;
  const usadas: string[] = [];

  for (let i = 0; i < MAX_LLAMADAS_MODELO; i++) {
    const r = await llm.chat(mensajes, HERRAMIENTAS, {
      vision: imagenPendiente,
    });
    if (r.llamadas.length === 0) {
      if (usadas.length > 0) {
        logger?.log(`Herramientas del agente: ${usadas.join(', ')}`);
      }
      return {
        texto: sinFalsoGuardado((r.texto ?? '').trim()),
        propuesta: ctx.propuesta,
        tocada: ctx.tocada,
        mostrarMenu: ctx.mostrarMenu,
        herramientas: usadas,
      };
    }
    mensajes.push({
      role: 'assistant',
      content: r.texto,
      tool_calls: r.llamadas.map((l) => ({
        id: l.id,
        type: 'function' as const,
        function: { name: l.nombre, arguments: l.argumentos },
      })),
    });
    let soloPropuestasExitosas = r.llamadas.length > 0;
    for (const [j, l] of r.llamadas.entries()) {
      let contenido: string;
      if (j >= MAX_HERRAMIENTAS_POR_RESPUESTA) {
        contenido = JSON.stringify({
          ok: false,
          error: 'Demasiadas herramientas a la vez; pide menos.',
        });
        soloPropuestasExitosas = false;
      } else {
        usadas.push(l.nombre);
        contenido = await ejecutarHerramienta(l.nombre, l.argumentos, ctx);
        if (
          !HERRAMIENTAS_PROPUESTA.has(l.nombre) ||
          !herramientaFueExitosa(contenido)
        ) {
          soloPropuestasExitosas = false;
        }
      }
      mensajes.push({ role: 'tool', tool_call_id: l.id, content: contenido });
    }
    // Ya se extrajeron los datos de la foto en la propuesta: en la ronda de
    // cierre no hace falta reenviar el base64 ni pagar otra llamada de visión.
    if (imagenPendiente && soloPropuestasExitosas) {
      imagenPendiente = false;
      mensajes[indiceUsuario] = {
        role: 'user',
        content: [bloqueTexto, { type: 'text', text: '[imagen ya analizada]' }],
      };
    }
  }
  logger?.warn(`El agente se pasó de ${MAX_LLAMADAS_MODELO} llamadas`);
  throw new ErrorAgente('Se pasó del límite de llamadas al modelo');
}
