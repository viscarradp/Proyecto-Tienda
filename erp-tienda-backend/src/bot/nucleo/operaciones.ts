import { createHash } from 'crypto';
import { HttpException, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AjustesInventarioService } from '../../ajustes_inventario/ajustes_inventario.service';
import { CategoriasService } from '../../categorias/categorias.service';
import { CuentasPorPagarService } from '../../cuentas_por_pagar/cuentas_por_pagar.service';
import { MovimientosFinancierosService } from '../../movimientos_financieros/movimientos_financieros.service';
import { PresentacionesService } from '../../presentaciones/presentaciones.service';
import {
  CATEGORIA_POR_REVISAR,
  ProductosService,
} from '../../productos/productos.service';
import { normalizarTexto } from './alias.service';
import { mensajeDeHttp } from './alta-producto';
import {
  esObj,
  jsonCanonico,
  limpiarCodigoBarras,
  numero,
  Obj,
  texto,
} from './borrador';
import {
  limpiarNombre,
  MAX_NOMBRE_PRODUCTO,
  MAX_PRESENTACION,
} from './borrador-producto';
import { Catalogo } from './catalogo';
import { BotonBot, RespuestaBot } from './contrato';
import { BOTON_MENU } from './menu';
import { BOTON_CANCELAR, dinero, recortar } from './resumen';
import { mensajeCodigoRepetido } from './resumen-producto';

export const ORIGENES_FONDO_SIMPLE = ['GAVETA', 'BOVEDA'] as const;
export type OrigenFondoSimple = (typeof ORIGENES_FONDO_SIMPLE)[number];

export const TIPOS_AJUSTE_BOT = [
  'QUEBRADO',
  'VENCIDO',
  'ROBO',
  'CONTEO',
  'CONTEO_SOBRANTE',
] as const;
export type TipoAjusteBot = (typeof TIPOS_AJUSTE_BOT)[number];

const ETIQUETA_TIPO_AJUSTE: Record<TipoAjusteBot, string> = {
  QUEBRADO: 'Quebrado / dañado',
  VENCIDO: 'Vencido',
  ROBO: 'Robo',
  CONTEO: 'Faltante de conteo',
  CONTEO_SOBRANTE: 'Sobrante de conteo',
};

const ETIQUETA_ORIGEN: Record<OrigenFondoSimple, string> = {
  GAVETA: 'Gaveta',
  BOVEDA: 'Bóveda',
};

const MAX_DINERO = 999999.99;
const MAX_CANTIDAD = 99999;
const MINUTOS_DESHACER_OP = 10;

export interface BorradorCategoria {
  nombre: string | null;
}

export interface EdicionPresentacion {
  presentacion_id: number;
  descripcion?: string | null;
  precio_venta?: number | null;
  codigo_barras?: string | null;
  quitar_codigo?: boolean;
  factor?: number | null;
}

export interface NuevaPresentacion {
  descripcion: string;
  factor: number;
  precio_venta: number;
  codigo_barras: string | null;
}

export interface BorradorEdicionProducto {
  producto_id: number | null;
  nombre?: string | null;
  categoria_id?: number | null;
  marcar_revisado?: boolean;
  editar_presentacion?: EdicionPresentacion | null;
  nueva_presentacion?: NuevaPresentacion | null;
}

export interface BorradorGasto {
  descripcion: string | null;
  monto: number | null;
  origen_fondos: OrigenFondoSimple | null;
  categoria_gasto_id: number | null;
}

export interface BorradorAbono {
  cuenta_id: number | null;
  monto: number | null;
  origen: OrigenFondoSimple | null;
  nota: string | null;
}

export interface BorradorAjuste {
  producto_id: number | null;
  cantidad: number | null;
  tipo_ajuste: TipoAjusteBot | null;
  justificacion: string | null;
}

export type PropuestaOperacion =
  | { tipo: 'categoria'; borrador: BorradorCategoria }
  | { tipo: 'editar_producto'; borrador: BorradorEdicionProducto }
  | { tipo: 'gasto'; borrador: BorradorGasto }
  | { tipo: 'abono'; borrador: BorradorAbono }
  | { tipo: 'ajuste'; borrador: BorradorAjuste };

export const TIPOS_PROPUESTA_OPERACION = [
  'categoria',
  'editar_producto',
  'gasto',
  'abono',
  'ajuste',
] as const;

export function esPropuestaOperacion(p: {
  tipo: string;
}): p is PropuestaOperacion {
  return (TIPOS_PROPUESTA_OPERACION as readonly string[]).includes(p.tipo);
}

/** Datos vivos de BD para evaluar y resumir una propuesta operativa. */
export interface DatosOperacion {
  categoriaGastoNombre?: string | null;
  cuenta?: {
    id: number;
    acreedor: string;
    saldo_pendiente: number;
    monto_deuda: number;
  } | null;
  producto?: {
    id: number;
    nombre: string;
    activo: boolean;
    por_revisar: boolean;
    categoria: string | null;
    stock_total: number;
    tiene_lotes: boolean;
    presentaciones: {
      id: number;
      descripcion: string;
      factor: number;
      precio_venta: number;
      codigo_barras: string | null;
    }[];
  } | null;
}

export interface EvaluacionOperacion {
  faltantes: string[];
  avisos: string[];
  conflictos: string[];
  completo: boolean;
  /** Solo falta elegir Gaveta o Bóveda (muestra botones rápidos). */
  pideOrigenSimple: boolean;
}

export function operacionVacia(p: PropuestaOperacion): boolean {
  switch (p.tipo) {
    case 'categoria':
      return !p.borrador.nombre;
    case 'editar_producto':
      return p.borrador.producto_id === null;
    case 'gasto':
      return (
        !p.borrador.descripcion &&
        p.borrador.monto === null &&
        p.borrador.origen_fondos === null
      );
    case 'abono':
      return (
        p.borrador.cuenta_id === null &&
        p.borrador.monto === null &&
        p.borrador.origen === null
      );
    case 'ajuste':
      return (
        p.borrador.producto_id === null &&
        p.borrador.cantidad === null &&
        p.borrador.tipo_ajuste === null
      );
  }
}

export function huellaOperacion(p: PropuestaOperacion): string {
  return createHash('sha256')
    .update(jsonCanonico(p))
    .digest('hex')
    .slice(0, 10);
}

function enteroOpcional(v: unknown, campo: string): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) {
    throw new Error(`${campo} debe ser un entero positivo o null`);
  }
  return v;
}

function codigoBarrasOpcional(v: unknown, campo: string): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string' && typeof v !== 'number') {
    throw new Error(`${campo} debe ser texto o null`);
  }
  const t = String(v).trim();
  if (t === '') return null;
  const limpio = limpiarCodigoBarras(t);
  if (limpio === null) throw new Error(`${campo} debe tener solo números`);
  return limpio;
}

function origenSimpleOpcional(
  v: unknown,
  campo: string,
): OrigenFondoSimple | null {
  if (v === null || v === undefined) return null;
  if (
    typeof v !== 'string' ||
    !ORIGENES_FONDO_SIMPLE.includes(v as OrigenFondoSimple)
  ) {
    throw new Error(`${campo} debe ser GAVETA, BOVEDA o null`);
  }
  return v as OrigenFondoSimple;
}

// ── Validadores de argumentos del modelo ──────────────────────────────────────

export function validarArgsCategoria(crudo: unknown): BorradorCategoria {
  if (!esObj(crudo)) throw new Error('Los argumentos deben ser un objeto');
  const raw = texto(crudo.nombre, 'nombre', 200, false);
  const nombre = raw === null ? null : limpiarNombre(raw);
  if (nombre !== null && nombre.length > 100) {
    throw new Error('nombre pasa de 100 caracteres');
  }
  if (
    nombre !== null &&
    normalizarTexto(nombre) === normalizarTexto(CATEGORIA_POR_REVISAR)
  ) {
    throw new Error('Ese nombre de categoría está reservado por el sistema');
  }
  return { nombre };
}

export function validarArgsEdicionProducto(
  crudo: unknown,
  categoriaValida: (id: number) => boolean,
): { borrador: BorradorEdicionProducto; advertencias: string[] } {
  if (!esObj(crudo)) throw new Error('Los argumentos deben ser un objeto');
  const a: Obj = crudo;
  const advertencias: string[] = [];
  const producto_id = enteroOpcional(a.producto_id, 'producto_id');

  const nombreRaw = texto(a.nombre, 'nombre', 500, false);
  const nombre = nombreRaw === null ? null : limpiarNombre(nombreRaw);
  if (nombre !== null && nombre.length > MAX_NOMBRE_PRODUCTO) {
    throw new Error(`nombre pasa de ${MAX_NOMBRE_PRODUCTO} caracteres`);
  }

  let categoria_id: number | null | undefined = undefined;
  if (a.categoria_id !== undefined && a.categoria_id !== null) {
    const cid = enteroOpcional(a.categoria_id, 'categoria_id');
    if (cid !== null && categoriaValida(cid)) {
      categoria_id = cid;
    } else if (cid !== null) {
      advertencias.push(`La categoría ${cid} no existe.`);
    }
  }

  let marcar_revisado: boolean | undefined = undefined;
  if (a.marcar_revisado !== undefined && a.marcar_revisado !== null) {
    if (typeof a.marcar_revisado !== 'boolean') {
      throw new Error('marcar_revisado debe ser booleano');
    }
    marcar_revisado = a.marcar_revisado;
  }

  let editar_presentacion: EdicionPresentacion | null = null;
  if (a.editar_presentacion !== undefined && a.editar_presentacion !== null) {
    if (!esObj(a.editar_presentacion)) {
      throw new Error('editar_presentacion debe ser un objeto');
    }
    const ep = a.editar_presentacion;
    const pid = enteroOpcional(
      ep.presentacion_id,
      'editar_presentacion.presentacion_id',
    );
    if (pid === null) {
      throw new Error('editar_presentacion.presentacion_id es obligatorio');
    }
    const descripcion = texto(
      ep.descripcion,
      'editar_presentacion.descripcion',
      MAX_PRESENTACION,
      false,
    );
    const precio_venta = numero(
      ep.precio_venta,
      'editar_presentacion.precio_venta',
      { max: MAX_DINERO, obligatorio: false },
    );
    const factor = numero(ep.factor, 'editar_presentacion.factor', {
      max: MAX_CANTIDAD,
      obligatorio: false,
      decimales: 3,
    });
    const quitar_codigo = ep.quitar_codigo === true;
    const codigo_barras = quitar_codigo
      ? null
      : codigoBarrasOpcional(
          ep.codigo_barras,
          'editar_presentacion.codigo_barras',
        );
    editar_presentacion = {
      presentacion_id: pid,
      ...(descripcion !== null ? { descripcion } : {}),
      ...(precio_venta !== null ? { precio_venta } : {}),
      ...(factor !== null ? { factor } : {}),
      ...(quitar_codigo ? { quitar_codigo: true } : {}),
      ...(codigo_barras !== null ? { codigo_barras } : {}),
    };
  }

  let nueva_presentacion: NuevaPresentacion | null = null;
  if (a.nueva_presentacion !== undefined && a.nueva_presentacion !== null) {
    if (!esObj(a.nueva_presentacion)) {
      throw new Error('nueva_presentacion debe ser un objeto');
    }
    const np = a.nueva_presentacion;
    const descripcion = texto(
      np.descripcion,
      'nueva_presentacion.descripcion',
      MAX_PRESENTACION,
      true,
    )!;
    const factor = numero(
      np.factor === undefined ? 1 : np.factor,
      'nueva_presentacion.factor',
      { max: MAX_CANTIDAD, obligatorio: true, decimales: 3 },
    )!;
    const precio_venta = numero(
      np.precio_venta,
      'nueva_presentacion.precio_venta',
      { max: MAX_DINERO, obligatorio: true },
    )!;
    const codigo_barras = codigoBarrasOpcional(
      np.codigo_barras,
      'nueva_presentacion.codigo_barras',
    );
    nueva_presentacion = { descripcion, factor, precio_venta, codigo_barras };
  }

  return {
    borrador: {
      producto_id,
      ...(nombre !== null ? { nombre } : {}),
      ...(categoria_id !== undefined ? { categoria_id } : {}),
      ...(marcar_revisado !== undefined ? { marcar_revisado } : {}),
      ...(editar_presentacion ? { editar_presentacion } : {}),
      ...(nueva_presentacion ? { nueva_presentacion } : {}),
    },
    advertencias,
  };
}

export function validarArgsGasto(crudo: unknown): BorradorGasto {
  if (!esObj(crudo)) throw new Error('Los argumentos deben ser un objeto');
  const descripcion = texto(crudo.descripcion, 'descripcion', 500, false);
  const monto = numero(crudo.monto, 'monto', {
    max: MAX_DINERO,
    obligatorio: false,
  });
  const origen_fondos = origenSimpleOpcional(
    crudo.origen_fondos,
    'origen_fondos',
  );
  const categoria_gasto_id = enteroOpcional(
    crudo.categoria_gasto_id,
    'categoria_gasto_id',
  );
  return { descripcion, monto, origen_fondos, categoria_gasto_id };
}

export function validarArgsAbono(crudo: unknown): BorradorAbono {
  if (!esObj(crudo)) throw new Error('Los argumentos deben ser un objeto');
  const cuenta_id = enteroOpcional(crudo.cuenta_id, 'cuenta_id');
  const monto = numero(crudo.monto, 'monto', {
    max: MAX_DINERO,
    obligatorio: false,
  });
  const origen = origenSimpleOpcional(crudo.origen, 'origen');
  const nota = texto(crudo.nota, 'nota', 255, false);
  return { cuenta_id, monto, origen, nota };
}

export function validarArgsAjuste(crudo: unknown): BorradorAjuste {
  if (!esObj(crudo)) throw new Error('Los argumentos deben ser un objeto');
  const producto_id = enteroOpcional(crudo.producto_id, 'producto_id');
  const cantidad = numero(crudo.cantidad, 'cantidad', {
    max: MAX_CANTIDAD,
    obligatorio: false,
    decimales: 3,
  });
  let tipo_ajuste: TipoAjusteBot | null = null;
  if (crudo.tipo_ajuste !== null && crudo.tipo_ajuste !== undefined) {
    if (
      typeof crudo.tipo_ajuste !== 'string' ||
      !TIPOS_AJUSTE_BOT.includes(crudo.tipo_ajuste as TipoAjusteBot)
    ) {
      throw new Error(
        `tipo_ajuste debe ser ${TIPOS_AJUSTE_BOT.join(', ')} o null`,
      );
    }
    tipo_ajuste = crudo.tipo_ajuste as TipoAjusteBot;
  }
  const justificacion = texto(crudo.justificacion, 'justificacion', 500, false);
  return { producto_id, cantidad, tipo_ajuste, justificacion };
}

// ── Carga mínima de datos vivos para evaluar y resumir ────────────────────────

export async function cargarDatosOperacion(
  prisma: PrismaService,
  p: PropuestaOperacion,
): Promise<DatosOperacion> {
  if (p.tipo === 'gasto' && p.borrador.categoria_gasto_id !== null) {
    const cat = await prisma.categorias_gastos.findUnique({
      where: { id: p.borrador.categoria_gasto_id },
      select: { nombre: true },
    });
    return { categoriaGastoNombre: cat?.nombre ?? null };
  }
  if (p.tipo === 'abono' && p.borrador.cuenta_id !== null) {
    const cuenta = await prisma.cuentas_por_pagar.findUnique({
      where: { id: p.borrador.cuenta_id },
      select: {
        id: true,
        acreedor: true,
        saldo_pendiente: true,
        monto_deuda: true,
      },
    });
    return {
      cuenta: cuenta
        ? {
            id: cuenta.id,
            acreedor: cuenta.acreedor,
            saldo_pendiente: Number(cuenta.saldo_pendiente),
            monto_deuda: Number(cuenta.monto_deuda),
          }
        : null,
    };
  }
  if (
    (p.tipo === 'editar_producto' || p.tipo === 'ajuste') &&
    p.borrador.producto_id !== null
  ) {
    const prod = await prisma.productos.findUnique({
      where: { id: p.borrador.producto_id },
      include: { categorias: true, presentaciones: true },
    });
    if (!prod) return { producto: null };
    let stock_total = 0;
    let tiene_lotes = false;
    if (p.tipo === 'ajuste') {
      const [agg, totalLotes] = await Promise.all([
        prisma.lotes_inventario.aggregate({
          where: { producto_id: prod.id },
          _sum: { cantidad_disponible: true },
        }),
        prisma.lotes_inventario.count({ where: { producto_id: prod.id } }),
      ]);
      stock_total = Number(agg._sum.cantidad_disponible ?? 0);
      tiene_lotes = totalLotes > 0;
    }
    return {
      producto: {
        id: prod.id,
        nombre: prod.nombre,
        activo: prod.activo,
        por_revisar: prod.por_revisar,
        categoria: prod.categorias?.nombre ?? null,
        stock_total,
        tiene_lotes,
        presentaciones: prod.presentaciones.map((x) => ({
          id: x.id,
          descripcion: x.descripcion,
          factor: Number(x.factor_conversion),
          precio_venta: Number(x.precio_venta),
          codigo_barras: x.codigo_barras,
        })),
      },
    };
  }
  return {};
}

// ── Evaluación y resumen en español llano ─────────────────────────────────────

function tieneAlgunCambioEdicion(b: BorradorEdicionProducto): boolean {
  const ep = b.editar_presentacion;
  const editaPres =
    !!ep &&
    (ep.descripcion !== undefined ||
      ep.precio_venta !== undefined ||
      ep.factor !== undefined ||
      ep.codigo_barras !== undefined ||
      ep.quitar_codigo === true);
  return (
    b.nombre !== undefined ||
    b.categoria_id !== undefined ||
    b.marcar_revisado === true ||
    editaPres ||
    !!b.nueva_presentacion
  );
}

export function evaluarOperacion(
  p: PropuestaOperacion,
  cat: Catalogo,
  datos: DatosOperacion,
): EvaluacionOperacion {
  const faltantes: string[] = [];
  const avisos: string[] = [];
  const conflictos: string[] = [];
  let pideOrigenSimple = false;

  switch (p.tipo) {
    case 'categoria': {
      const nombre = p.borrador.nombre;
      if (!nombre) {
        faltantes.push('¿Cómo se va a llamar la categoría?');
      } else {
        const existe = cat.categorias.find(
          (c) => normalizarTexto(c.nombre) === normalizarTexto(nombre),
        );
        if (existe) {
          conflictos.push(`Ya existe la categoría «${existe.nombre}».`);
        }
      }
      break;
    }

    case 'editar_producto': {
      const b = p.borrador;
      if (b.producto_id === null) {
        faltantes.push('¿Qué producto quieres editar?');
        break;
      }
      if (!datos.producto) {
        conflictos.push('No encontré ese producto en el catálogo.');
        break;
      }
      if (!tieneAlgunCambioEdicion(b)) {
        faltantes.push('¿Qué dato quieres cambiarle?');
      }
      if (b.editar_presentacion) {
        const ep = b.editar_presentacion;
        const actual = datos.producto.presentaciones.find(
          (x) => x.id === ep.presentacion_id,
        );
        if (!actual) {
          conflictos.push('Esa presentación no pertenece a este producto.');
        } else if (ep.codigo_barras) {
          const dueno = cat.porCodigo(ep.codigo_barras);
          if (dueno && dueno.id !== ep.presentacion_id) {
            conflictos.push(mensajeCodigoRepetido(dueno.producto));
          }
        }
      }
      if (b.nueva_presentacion?.codigo_barras) {
        const dueno = cat.porCodigo(b.nueva_presentacion.codigo_barras);
        if (dueno) conflictos.push(mensajeCodigoRepetido(dueno.producto));
      }
      break;
    }

    case 'gasto': {
      const b = p.borrador;
      if (!b.descripcion) faltantes.push('¿En qué se gastó el dinero?');
      if (b.monto === null) faltantes.push('¿Cuánto fue el gasto?');
      if (b.origen_fondos === null) {
        faltantes.push('¿De dónde salió: Gaveta o Bóveda?');
        if (b.descripcion && b.monto !== null) pideOrigenSimple = true;
      }
      if (b.categoria_gasto_id !== null && !datos.categoriaGastoNombre) {
        avisos.push('Esa categoría de gasto no existe; quedará en «Otros».');
      }
      break;
    }

    case 'abono': {
      const b = p.borrador;
      if (b.cuenta_id === null) {
        faltantes.push('¿A qué deuda de proveedor quieres abonar?');
      } else if (!datos.cuenta) {
        conflictos.push('No encontré esa deuda.');
      } else if (datos.cuenta.saldo_pendiente <= 0) {
        conflictos.push(
          `La deuda con ${datos.cuenta.acreedor} ya está pagada.`,
        );
      } else if (b.monto !== null && b.monto > datos.cuenta.saldo_pendiente) {
        conflictos.push(
          `El abono (${dinero(b.monto)}) pasa de lo que debes (${dinero(datos.cuenta.saldo_pendiente)}).`,
        );
      }
      if (b.monto === null) faltantes.push('¿Cuánto quieres abonar?');
      if (b.origen === null) {
        faltantes.push('¿De dónde sale el pago: Gaveta o Bóveda?');
        if (
          b.cuenta_id !== null &&
          b.monto !== null &&
          conflictos.length === 0
        ) {
          pideOrigenSimple = true;
        }
      }
      break;
    }

    case 'ajuste': {
      const b = p.borrador;
      if (b.producto_id === null) {
        faltantes.push('¿De qué producto es el ajuste?');
      } else if (!datos.producto) {
        conflictos.push('No encontré ese producto en el catálogo.');
      }
      if (b.tipo_ajuste === null) {
        faltantes.push(
          '¿Por qué es el ajuste (quebrado, vencido, robo o conteo)?',
        );
      }
      if (b.cantidad === null) {
        faltantes.push('¿Cuántas unidades son?');
      }
      if (datos.producto && b.tipo_ajuste && b.cantidad !== null) {
        if (b.tipo_ajuste === 'CONTEO_SOBRANTE') {
          if (!datos.producto.tiene_lotes) {
            conflictos.push(
              `«${datos.producto.nombre}» aún no tiene lotes; registra primero una compra.`,
            );
          }
        } else if (b.cantidad > datos.producto.stock_total) {
          conflictos.push(
            `Solo quedan ${datos.producto.stock_total} unidades de «${datos.producto.nombre}».`,
          );
        }
      }
      break;
    }
  }

  return {
    faltantes,
    avisos,
    conflictos,
    completo: faltantes.length === 0 && conflictos.length === 0,
    pideOrigenSimple,
  };
}

export function respuestaOperacion(
  p: PropuestaOperacion,
  cat: Catalogo,
  datos: DatosOperacion,
): RespuestaBot {
  const ev = evaluarOperacion(p, cat, datos);
  const lineas: string[] = [];

  switch (p.tipo) {
    case 'categoria':
      lineas.push('Nueva categoría:');
      lineas.push(`- Nombre: ${p.borrador.nombre ?? '(falta)'}`);
      break;

    case 'editar_producto': {
      const b = p.borrador;
      const prod = datos.producto;
      lineas.push(`Editar producto: ${prod?.nombre ?? '(falta)'}`);
      if (b.nombre) lineas.push(`- Nuevo nombre: ${b.nombre}`);
      if (b.categoria_id !== undefined && b.categoria_id !== null) {
        const nuevaCat = cat.nombreCategoria(b.categoria_id) ?? 'Sin categoría';
        lineas.push(
          `- Categoría: ${prod?.categoria ?? 'Sin categoría'} → ${nuevaCat}`,
        );
      }
      if (b.marcar_revisado) lineas.push('- Quitar marca «Por revisar»');
      if (b.editar_presentacion) {
        const ep = b.editar_presentacion;
        const actual = prod?.presentaciones.find(
          (x) => x.id === ep.presentacion_id,
        );
        const desc = actual?.descripcion ?? `#${ep.presentacion_id}`;
        if (ep.descripcion) {
          lineas.push(`- Presentación: ${desc} → ${ep.descripcion}`);
        }
        if (ep.precio_venta !== undefined && ep.precio_venta !== null) {
          const antes = actual ? `${dinero(actual.precio_venta)} → ` : '';
          lineas.push(`- Precio (${desc}): ${antes}${dinero(ep.precio_venta)}`);
        }
        if (ep.factor !== undefined && ep.factor !== null) {
          lineas.push(`- Unidades (${desc}): ${ep.factor}`);
        }
        if (ep.quitar_codigo) {
          lineas.push(`- Código (${desc}): quitar`);
        } else if (ep.codigo_barras) {
          lineas.push(`- Código (${desc}): ${ep.codigo_barras}`);
        }
      }
      if (b.nueva_presentacion) {
        const np = b.nueva_presentacion;
        const trae = np.factor !== 1 ? ` (${np.factor} uds)` : '';
        const cod = np.codigo_barras ? ` · código ${np.codigo_barras}` : '';
        lineas.push(
          `- Nueva presentación: ${np.descripcion}${trae} a ${dinero(np.precio_venta)}${cod}`,
        );
      }
      break;
    }

    case 'gasto': {
      const b = p.borrador;
      lineas.push('Gasto:');
      lineas.push(`- Concepto: ${b.descripcion ?? '(falta)'}`);
      lineas.push(`- Monto: ${b.monto !== null ? dinero(b.monto) : '(falta)'}`);
      lineas.push(`- Categoría: ${datos.categoriaGastoNombre ?? 'Otros'}`);
      lineas.push(
        `- Sale de: ${b.origen_fondos ? ETIQUETA_ORIGEN[b.origen_fondos] : '(falta)'}`,
      );
      break;
    }

    case 'abono': {
      const b = p.borrador;
      const c = datos.cuenta;
      lineas.push(
        `Abono a proveedor: ${c ? `${c.acreedor} (deuda #${c.id})` : '(falta)'}`,
      );
      if (c) lineas.push(`- Saldo actual: ${dinero(c.saldo_pendiente)}`);
      lineas.push(`- Abono: ${b.monto !== null ? dinero(b.monto) : '(falta)'}`);
      if (c && b.monto !== null && b.monto <= c.saldo_pendiente) {
        lineas.push(
          `- Queda debiendo: ${dinero(Math.round((c.saldo_pendiente - b.monto) * 100) / 100)}`,
        );
      }
      lineas.push(
        `- Sale de: ${b.origen ? ETIQUETA_ORIGEN[b.origen] : '(falta)'}`,
      );
      if (b.nota) lineas.push(`- Nota: ${b.nota}`);
      break;
    }

    case 'ajuste': {
      const b = p.borrador;
      const prod = datos.producto;
      lineas.push(`Ajuste de inventario: ${prod?.nombre ?? '(falta)'}`);
      lineas.push(
        `- Tipo: ${b.tipo_ajuste ? ETIQUETA_TIPO_AJUSTE[b.tipo_ajuste] : '(falta)'}`,
      );
      lineas.push(
        `- Cantidad: ${b.cantidad !== null ? `${b.cantidad} uds` : '(falta)'}`,
      );
      if (prod && b.cantidad !== null && b.tipo_ajuste) {
        const despues =
          b.tipo_ajuste === 'CONTEO_SOBRANTE'
            ? prod.stock_total + b.cantidad
            : Math.max(0, prod.stock_total - b.cantidad);
        lineas.push(`- Stock: ${prod.stock_total} → ${despues}`);
      }
      if (b.justificacion) lineas.push(`- Motivo: ${b.justificacion}`);
      break;
    }
  }

  for (const a of ev.avisos) lineas.push('', a);
  for (const c of ev.conflictos) lineas.push('', c);
  if (ev.faltantes.length > 0 && !ev.pideOrigenSimple) {
    lineas.push('', 'Falta:', ...ev.faltantes.map((f) => `- ${f}`));
  }

  let botones: BotonBot[][];
  if (ev.completo) {
    botones = [
      [
        { texto: 'Sí, guardar', datos: `guardarop:${huellaOperacion(p)}` },
        BOTON_CANCELAR,
      ],
    ];
  } else if (ev.pideOrigenSimple) {
    botones = [
      [
        { texto: 'Gaveta', datos: 'origenop:GAVETA' },
        { texto: 'Bóveda', datos: 'origenop:BOVEDA' },
        BOTON_CANCELAR,
      ],
    ];
  } else {
    botones = [[BOTON_CANCELAR]];
  }

  return { texto: recortar(lineas.join('\n')), botones };
}

// ── Ejecución real (solo al tocar "Sí, guardar") y Deshacer ───────────────────

export type ResultadoEjecucion =
  | { ok: true; respuesta: RespuestaBot }
  | { ok: false; mensaje: string; quitarOrigen?: boolean };

export class EjecutorOperacionesBot {
  private readonly logger = new Logger(EjecutorOperacionesBot.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly categorias: CategoriasService,
    private readonly productos: ProductosService,
    private readonly presentaciones: PresentacionesService,
    private readonly movimientos: MovimientosFinancierosService,
    private readonly cuentas: CuentasPorPagarService,
    private readonly ajustes: AjustesInventarioService,
  ) {}

  async ejecutar(
    p: PropuestaOperacion,
    usuarioId: number,
  ): Promise<ResultadoEjecucion> {
    try {
      switch (p.tipo) {
        case 'categoria': {
          const creada = await this.categorias.create({
            nombre: p.borrador.nombre!,
          });
          if (!creada) throw new Error('No se pudo crear la categoría');
          return {
            ok: true,
            respuesta: {
              texto: `Listo, creé la categoría «${creada.nombre}».`,
              botones: [
                [
                  { texto: 'Deshacer', datos: `deshacerc:${creada.id}` },
                  BOTON_MENU,
                ],
              ],
            },
          };
        }

        case 'editar_producto': {
          const b = p.borrador;
          const cambios: string[] = [];
          const datosProd: {
            nombre?: string;
            categoria_id?: number;
            por_revisar?: boolean;
          } = {};
          if (b.nombre) {
            datosProd.nombre = b.nombre;
            cambios.push(`nombre «${b.nombre}»`);
          }
          if (b.categoria_id !== undefined && b.categoria_id !== null) {
            datosProd.categoria_id = b.categoria_id;
            datosProd.por_revisar = false;
            cambios.push('categoría actualizada');
          } else if (b.marcar_revisado) {
            datosProd.por_revisar = false;
            cambios.push('marcado revisado');
          }
          if (Object.keys(datosProd).length > 0) {
            await this.productos.update(b.producto_id!, datosProd);
          }
          if (b.editar_presentacion) {
            const ep = b.editar_presentacion;
            const dto: {
              descripcion?: string;
              precio_venta?: number;
              factor_conversion?: number;
              codigo_barras?: string | null;
            } = {};
            if (ep.descripcion) dto.descripcion = ep.descripcion;
            if (ep.precio_venta !== undefined && ep.precio_venta !== null) {
              dto.precio_venta = ep.precio_venta;
              cambios.push(`precio ${dinero(ep.precio_venta)}`);
            }
            if (ep.factor !== undefined && ep.factor !== null) {
              dto.factor_conversion = ep.factor;
              cambios.push(`factor ${ep.factor}`);
            }
            if (ep.quitar_codigo) {
              dto.codigo_barras = null;
              cambios.push('sin código de barras');
            } else if (ep.codigo_barras) {
              dto.codigo_barras = ep.codigo_barras;
              cambios.push(`código ${ep.codigo_barras}`);
            }
            if (Object.keys(dto).length > 0) {
              await this.presentaciones.update(
                ep.presentacion_id,
                dto,
                usuarioId,
              );
            }
          }
          if (b.nueva_presentacion) {
            const np = b.nueva_presentacion;
            await this.presentaciones.create({
              producto_id: b.producto_id!,
              descripcion: np.descripcion,
              factor_conversion: np.factor,
              precio_venta: np.precio_venta,
              codigo_barras: np.codigo_barras,
            });
            cambios.push(
              `nueva presentación «${np.descripcion}» a ${dinero(np.precio_venta)}`,
            );
          }
          const prod = await this.productos.findOne(b.producto_id!);
          return {
            ok: true,
            respuesta: {
              texto: recortar(
                `Listo, actualicé «${prod.nombre}» (${cambios.join(', ')}).`,
              ),
              botones: [[BOTON_MENU]],
            },
          };
        }

        case 'gasto': {
          const b = p.borrador;
          const mov = await this.movimientos.create(
            {
              tipo_movimiento: 'EGRESO_OPERATIVO',
              monto: b.monto!,
              descripcion: b.descripcion!,
              origen_fondos: b.origen_fondos!,
              ...(b.categoria_gasto_id !== null
                ? { categoria_gasto_id: b.categoria_gasto_id }
                : {}),
            },
            usuarioId,
          );
          const avisos = mov.avisos ?? [];
          return {
            ok: true,
            respuesta: {
              texto: recortar(
                [
                  `Listo, gasto #${mov.id} por ${dinero(b.monto!)} (${ETIQUETA_ORIGEN[b.origen_fondos!]}).`,
                  ...avisos,
                ].join('\n'),
              ),
              botones: [
                [
                  { texto: 'Deshacer', datos: `deshacerm:${mov.id}` },
                  BOTON_MENU,
                ],
              ],
            },
          };
        }

        case 'abono': {
          const b = p.borrador;
          const r = await this.cuentas.abonar(
            b.cuenta_id!,
            {
              monto: b.monto!,
              origen: b.origen!,
              nota: b.nota,
            },
            usuarioId,
          );
          const saldo = Number(r.saldo_pendiente);
          const avisos = r.avisos ?? [];
          const cierre =
            saldo <= 0
              ? '¡Deuda saldada!'
              : `Saldo restante: ${dinero(saldo)}.`;
          return {
            ok: true,
            respuesta: {
              texto: recortar(
                [
                  `Listo, abono de ${dinero(b.monto!)} a ${r.cuenta.acreedor} (${ETIQUETA_ORIGEN[b.origen!]}). ${cierre}`,
                  ...avisos,
                ].join('\n'),
              ),
              botones: [[BOTON_MENU]],
            },
          };
        }

        case 'ajuste': {
          const b = p.borrador;
          if (b.tipo_ajuste === 'CONTEO_SOBRANTE') {
            const aj = await this.ajustes.create(
              {
                producto_id: b.producto_id!,
                cantidad_ajustada: b.cantidad!,
                tipo_ajuste: 'CONTEO_SOBRANTE',
                justificacion: b.justificacion ?? undefined,
              },
              usuarioId,
              'ADMIN',
            );
            return {
              ok: true,
              respuesta: {
                texto: `Listo, sumé ${b.cantidad!} uds a «${aj.lotes_inventario.productos.nombre}» (sobrante de conteo).`,
                botones: [[BOTON_MENU]],
              },
            };
          }
          // Merma FIFO sobre los lotes con stock disponible.
          const lotes = await this.prisma.lotes_inventario.findMany({
            where: {
              producto_id: b.producto_id!,
              cantidad_disponible: { gt: 0 },
            },
            orderBy: [{ fecha_ingreso: 'asc' }, { id: 'asc' }],
            select: { id: true, cantidad_disponible: true },
          });
          let restante = b.cantidad!;
          const creados: { id: number; costo: number; nombre: string }[] = [];
          for (const lote of lotes) {
            if (restante <= 0) break;
            const disp = Number(lote.cantidad_disponible);
            const tomar = Math.round(Math.min(disp, restante) * 1000) / 1000;
            if (tomar <= 0) continue;
            const aj = await this.ajustes.create(
              {
                lote_id: lote.id,
                cantidad_ajustada: tomar,
                tipo_ajuste: b.tipo_ajuste!,
                justificacion: b.justificacion ?? undefined,
              },
              usuarioId,
              'ADMIN',
            );
            creados.push({
              id: aj.id,
              costo: Number(aj.costo_asumido),
              nombre: aj.lotes_inventario.productos.nombre,
            });
            restante = Math.round((restante - tomar) * 1000) / 1000;
          }
          if (creados.length === 0) {
            return {
              ok: false,
              mensaje: 'No hay lotes con stock disponible para esa merma.',
            };
          }
          const costoTotal =
            Math.round(creados.reduce((s, c) => s + c.costo, 0) * 100) / 100;
          const botones: BotonBot[][] =
            creados.length === 1
              ? [
                  [
                    { texto: 'Deshacer', datos: `deshacera:${creados[0].id}` },
                    BOTON_MENU,
                  ],
                ]
              : [[BOTON_MENU]];
          return {
            ok: true,
            respuesta: {
              texto: recortar(
                `Listo, registré merma de ${b.cantidad!} uds de «${creados[0].nombre}» (${ETIQUETA_TIPO_AJUSTE[b.tipo_ajuste!]}, pérdida ${dinero(costoTotal)}).`,
              ),
              botones,
            },
          };
        }
      }
    } catch (err) {
      if (err instanceof HttpException) {
        const msg = mensajeDeHttp(err);
        const usaGaveta =
          (p.tipo === 'gasto' && p.borrador.origen_fondos === 'GAVETA') ||
          (p.tipo === 'abono' && p.borrador.origen === 'GAVETA');
        if (usaGaveta && /turno.*abierto/i.test(msg)) {
          return {
            ok: false,
            mensaje: 'No hay caja abierta. ¿Lo sacamos de la Bóveda?',
            quitarOrigen: true,
          };
        }
        return { ok: false, mensaje: msg };
      }
      this.logger.error(
        `Falló operación ${p.tipo}: ${err instanceof Error ? err.message : 'error'}`,
      );
      throw err;
    }
  }

  async deshacerCategoria(id: number): Promise<RespuestaBot> {
    if (!Number.isInteger(id)) {
      return { texto: 'No encuentro esa categoría.' };
    }
    try {
      const borrada = await this.categorias.remove(id);
      return {
        texto: `Listo, deshice la categoría «${borrada.nombre}».`,
        botones: [[BOTON_MENU]],
      };
    } catch (err) {
      if (err instanceof HttpException) {
        return { texto: mensajeDeHttp(err) };
      }
      throw err;
    }
  }

  async deshacerMovimiento(
    id: number,
    motivo: string,
    usuarioId: number,
  ): Promise<RespuestaBot> {
    if (!Number.isInteger(id)) {
      return { texto: 'No encuentro ese gasto.' };
    }
    const mov = await this.prisma.movimientos_financieros.findUnique({
      where: { id },
    });
    if (!mov || mov.usuario_id !== usuarioId) {
      return { texto: 'No encuentro ese gasto entre los tuyos.' };
    }
    if (mov.anulado) {
      return { texto: `El gasto #${id} ya estaba deshecho.` };
    }
    const minutos = (Date.now() - (mov.fecha?.getTime() ?? 0)) / 60_000;
    if (minutos > MINUTOS_DESHACER_OP) {
      return {
        texto: `Ya pasaron más de ${MINUTOS_DESHACER_OP} minutos. Anúlalo desde la app.`,
      };
    }
    try {
      const r = await this.movimientos.anular(id, motivo, usuarioId);
      const avisos = r.avisos ?? [];
      return {
        texto: recortar(
          [`Listo, deshice el gasto #${id}.`, ...avisos].join('\n'),
        ),
        botones: [[BOTON_MENU]],
      };
    } catch (err) {
      if (err instanceof HttpException) {
        return { texto: mensajeDeHttp(err) };
      }
      throw err;
    }
  }

  async deshacerAjuste(
    id: number,
    motivo: string,
    usuarioId: number,
  ): Promise<RespuestaBot> {
    if (!Number.isInteger(id)) {
      return { texto: 'No encuentro esa merma.' };
    }
    const aj = await this.prisma.ajustes_inventario.findUnique({
      where: { id },
    });
    if (!aj || aj.usuario_id !== usuarioId) {
      return { texto: 'No encuentro esa merma entre las tuyas.' };
    }
    if (aj.anulado) {
      return { texto: `La merma #${id} ya estaba deshecha.` };
    }
    const minutos = (Date.now() - (aj.fecha?.getTime() ?? 0)) / 60_000;
    if (minutos > MINUTOS_DESHACER_OP) {
      return {
        texto: `Ya pasaron más de ${MINUTOS_DESHACER_OP} minutos. Anúlala desde la app.`,
      };
    }
    try {
      await this.ajustes.anular(id, motivo, usuarioId);
      return {
        texto: `Listo, deshice la merma #${id} y devolví las unidades al lote.`,
        botones: [[BOTON_MENU]],
      };
    } catch (err) {
      if (err instanceof HttpException) {
        return { texto: mensajeDeHttp(err) };
      }
      throw err;
    }
  }
}
