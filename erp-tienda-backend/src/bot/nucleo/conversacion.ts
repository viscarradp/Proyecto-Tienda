import { Prisma } from '@prisma/client';
import { Borrador } from './borrador';
import { BorradorProducto, productoEstaVacio } from './borrador-producto';
import { Catalogo } from './catalogo';
import { PresentacionVenta, presentacionesVentaDe } from './borrador';
import {
  operacionVacia,
  PropuestaOperacion,
  TIPOS_PROPUESTA_OPERACION,
} from './operaciones';

/** Lo que la dueña está armando. Solo el botón "Sí, guardar" escribe en BD. */
export type Propuesta =
  | { tipo: 'compra'; borrador: Borrador }
  | { tipo: 'producto'; borrador: BorradorProducto }
  | PropuestaOperacion;

export interface Turno {
  rol: 'dueña' | 'bot';
  texto: string;
}

/**
 * Memoria de la conversación. Va en `bot_conversaciones.borrador` (jsonb) con
 * `v: 2`, sin cambios de esquema:
 * `{ v: 2, turnos: [{ rol, texto }], propuesta: { tipo, borrador } | null }`.
 */
export interface Memoria {
  turnos: Turno[];
  propuesta: Propuesta | null;
}

export const MAX_TURNOS = 12;
export const MAX_TEXTO_TURNO = 600;
export const TEXTO_FOTO = '[foto]';

export function memoriaVacia(): Memoria {
  return { turnos: [], propuesta: null };
}

/** Compra sin productos, proveedor ni origen de pago: aún no dijo nada. */
export function compraVacia(b: Borrador): boolean {
  return (
    b.lineas.length === 0 &&
    b.productos_nuevos.length === 0 &&
    !b.proveedor &&
    !b.origen_pago
  );
}

/** Propuesta sin datos (o ausente). */
export function propuestaVacia(p: Propuesta | null): boolean {
  if (!p) return true;
  if (p.tipo === 'compra') return compraVacia(p.borrador);
  if (p.tipo === 'producto') return productoEstaVacio(p.borrador);
  return operacionVacia(p);
}

export function aJson(m: Memoria): Prisma.InputJsonValue {
  return {
    v: 2,
    turnos: m.turnos,
    propuesta: propuestaVacia(m.propuesta)
      ? null
      : { tipo: m.propuesta!.tipo, borrador: m.propuesta!.borrador },
  } as unknown as Prisma.InputJsonValue;
}

/**
 * Lee la memoria guardada. `null` = conversación nueva (hay que descartar la
 * fila): una fila vieja sin `v: 2` con el borrador vacío (o de producto, que
 * tenía otra forma) no sirve; una vieja con datos de compra se conserva como
 * propuesta de compra.
 */
export function deJson(valor: unknown): Memoria | null {
  const o = (valor ?? {}) as Record<string, unknown>;
  if (o.v === 2) {
    const turnos = Array.isArray(o.turnos)
      ? (o.turnos as Turno[]).filter(
          (t) =>
            t &&
            (t.rol === 'dueña' || t.rol === 'bot') &&
            typeof t.texto === 'string',
        )
      : [];
    const p = o.propuesta as
      | { tipo?: string; borrador?: unknown }
      | null
      | undefined;
    let propuesta: Propuesta | null = null;
    if (p && p.borrador && typeof p.borrador === 'object') {
      if (p.tipo === 'compra') {
        propuesta = { tipo: 'compra', borrador: p.borrador as Borrador };
      } else if (p.tipo === 'producto') {
        propuesta = {
          tipo: 'producto',
          borrador: p.borrador as BorradorProducto,
        };
      } else if (
        typeof p.tipo === 'string' &&
        (TIPOS_PROPUESTA_OPERACION as readonly string[]).includes(p.tipo)
      ) {
        propuesta = {
          tipo: p.tipo,
          borrador: p.borrador,
        } as PropuestaOperacion;
      }
    }
    return { turnos: turnos.slice(-MAX_TURNOS), propuesta };
  }
  if (o.tipo === 'producto') return null;
  const { tipo: _tipo, ...resto } = o;
  void _tipo;
  const compra = {
    proveedor: null,
    origen_pago: null,
    lineas: [],
    productos_nuevos: [],
    total_factura: null,
    preguntas: [],
    ...resto,
  } as Borrador;
  if (compraVacia(compra)) return null;
  return { turnos: [], propuesta: { tipo: 'compra', borrador: compra } };
}

function recortarTurno(texto: string): string {
  const t = texto.replace(/\s+/g, ' ').trim();
  return t.length > MAX_TEXTO_TURNO ? `${t.slice(0, MAX_TEXTO_TURNO - 1)}…` : t;
}

/** Agrega lo que dijo la dueña y lo que contestó el bot, y deja los últimos 12 turnos. */
export function conTurnos(
  m: Memoria,
  dueña: string,
  bot: string,
  propuesta: Propuesta | null,
): Memoria {
  return {
    turnos: [
      ...m.turnos,
      { rol: 'dueña' as const, texto: recortarTurno(dueña) },
      { rol: 'bot' as const, texto: recortarTurno(bot) },
    ].slice(-MAX_TURNOS),
    propuesta,
  };
}

/** Quita los códigos de barras que chocan (con un producto que ya existe o repetidos en la propuesta). */
function sinCodigosEnConflicto(
  venta: PresentacionVenta[],
  cat: Catalogo,
  vistos: Set<string>,
): PresentacionVenta[] {
  return venta.map((p) => {
    if (p.codigo_barras === null) return p;
    const choca =
      !!cat.porCodigo(p.codigo_barras) || vistos.has(p.codigo_barras);
    vistos.add(p.codigo_barras);
    return choca ? { ...p, codigo_barras: null } : p;
  });
}

/** Botón "Quitar el código": deja sin código solo las presentaciones que chocan. */
export function quitarCodigosEnConflicto(
  p: Propuesta,
  cat: Catalogo,
): Propuesta {
  const vistos = new Set<string>();
  if (p.tipo === 'producto') {
    return {
      tipo: 'producto',
      borrador: {
        ...p.borrador,
        presentaciones: sinCodigosEnConflicto(
          p.borrador.presentaciones,
          cat,
          vistos,
        ),
      },
    };
  }
  if (p.tipo !== 'compra') return p;
  return {
    tipo: 'compra',
    borrador: {
      ...p.borrador,
      productos_nuevos: p.borrador.productos_nuevos.map((n) => ({
        ...n,
        presentaciones_venta: sinCodigosEnConflicto(
          presentacionesVentaDe(n),
          cat,
          vistos,
        ),
      })),
    },
  };
}
