import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { saldoBovedaDerivado } from '../../common/cuentas-efectivo';
import {
  hoyEnZona,
  limitesDelDia,
  primerDiaDelMesEnZona,
  zonaHorariaNegocio,
} from '../../common/zona-horaria';
import { ReportesService } from '../../reportes/reportes.service';
import { normalizarTexto } from './alias.service';
import {
  Borrador,
  limpiarCodigoBarras,
  unirBorradores,
  validarObjetoModelo,
} from './borrador';
import { validarArgsProducto } from './borrador-producto';
import { Catalogo } from './catalogo';
import { Propuesta, propuestaVacia } from './conversacion';
import { HerramientaLlm } from './llm/cliente-llm';
import {
  cargarDatosOperacion,
  evaluarOperacion,
  ORIGENES_FONDO_SIMPLE,
  PropuestaOperacion,
  TIPOS_AJUSTE_BOT,
  validarArgsAbono,
  validarArgsAjuste,
  validarArgsCategoria,
  validarArgsEdicionProducto,
  validarArgsGasto,
} from './operaciones';
import { evaluarBorrador } from './resumen';
import { evaluarProducto } from './resumen-producto';

/** Máximo de resultados que una herramienta de lectura le devuelve al modelo. */
export const MAX_RESULTADOS = 15;
const MAX_RESPUESTA = 8000;

/**
 * Estado que las herramientas leen y, solo las de propuesta, modifican EN
 * MEMORIA. Ninguna herramienta escribe en la base: guardar es del botón.
 */
export interface ContextoHerramientas {
  prisma: PrismaService;
  catalogo: Catalogo;
  propuesta: Propuesta | null;
  /** Se propuso algo en este mensaje (el resumen del código se muestra). */
  tocada: boolean;
  /** El modelo pidió mostrar los botones del menú. */
  mostrarMenu: boolean;
  /** Fija por código las presentaciones que ya conoce (memoria de equivalencias). */
  aplicarAlias: (nuevo: Borrador, previo: Borrador | null) => Promise<Borrador>;
  /** Servicio de reportes para consultas de "Mi negocio" (solo lectura). */
  reportes?: ReportesService;
}

const fn = (
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[] = [],
): HerramientaLlm => ({
  type: 'function',
  function: {
    name,
    description,
    parameters: { type: 'object', properties, required },
  },
});

const PRESENTACION_VENTA = {
  type: 'object',
  properties: {
    descripcion: {
      type: 'string',
      description: 'Cómo se vende: Unidad, Libra, Paquete de 3, Caja...',
    },
    factor: {
      type: 'number',
      description:
        'Cuántas unidades sueltas trae (Unidad = 1, Paquete de 3 = 3)',
    },
    precio_venta: {
      type: ['number', 'null'],
      description: 'Precio de venta en dólares; null si no lo dijo',
    },
    codigo_barras: { type: ['string', 'null'], description: 'Solo dígitos' },
  },
  required: ['descripcion', 'factor'],
};

export const HERRAMIENTAS: HerramientaLlm[] = [
  fn(
    'buscar_productos',
    'Busca productos del catálogo (activos o no) por nombre o por código de barras. Devuelve id, nombre, categoría, presentaciones con precio y existencias (en unidades). Úsala SIEMPRE antes de proponer un producto y para responder consultas de precio o existencias.',
    {
      texto: { type: 'string', description: 'Parte del nombre' },
      codigo_barras: { type: 'string', description: 'Código de barras exacto' },
    },
  ),
  fn(
    'listar_categorias',
    'Lista las categorías existentes (id y nombre). Solo se puede usar una de estas.',
    {},
  ),
  fn(
    'buscar_proveedores',
    'Busca proveedores en las compras anteriores por nombre. Sin texto, devuelve los más recientes.',
    { texto: { type: 'string' } },
  ),
  fn(
    'estado_caja',
    'Dice si hay turno abierto (la Gaveta lo necesita) y los saldos de la Gaveta y de la Bóveda.',
    {},
  ),
  fn(
    'proponer_producto',
    'Propone dar de alta un producto. NO guarda: el código valida y la dueña confirma con un botón. Manda siempre la propuesta COMPLETA (reemplaza la anterior). Lleva al menos una presentación; la primera suele ser "Unidad" con factor 1.',
    {
      nombre: { type: 'string' },
      categoria_id: {
        type: ['integer', 'null'],
        description: 'Solo un id de listar_categorias; null = "Por revisar"',
      },
      presentaciones: { type: 'array', items: PRESENTACION_VENTA },
    },
    ['nombre', 'presentaciones'],
  ),
  fn(
    'proponer_compra',
    'Propone registrar una compra de mercadería. NO guarda: el código valida y la dueña confirma con un botón. Manda la propuesta COMPLETA (el proveedor y el origen del pago que ya tenía se conservan si no los mandas). Productos que ya existen van en "lineas" (por presentacion_id); los que no existen, en "productos_nuevos".',
    {
      proveedor: { type: ['string', 'null'] },
      origen_pago: {
        type: ['string', 'null'],
        enum: ['GAVETA', 'BOVEDA', 'CREDITO', 'CAPITAL', null],
        description:
          'GAVETA, BOVEDA, CREDITO (fiado) o CAPITAL (de su bolsa); null si no lo dijo',
      },
      lineas: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            texto_original: {
              type: 'string',
              description: 'Nombre como lo dijo, sin cantidad ni precio',
            },
            presentacion_id: { type: ['integer', 'null'] },
            cantidad: {
              type: 'number',
              description: 'Cuántas de lo que ella nombró compró',
            },
            paquete: {
              type: ['object', 'null'],
              properties: {
                descripcion: { type: 'string' },
                unidades: { type: ['number', 'null'] },
              },
            },
            total_linea: { type: ['number', 'null'] },
            precio_unitario: { type: ['number', 'null'] },
            confianza: { type: 'string', enum: ['alta', 'media', 'baja'] },
          },
          required: ['texto_original', 'cantidad'],
        },
      },
      productos_nuevos: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            nombre: { type: 'string' },
            categoria_id: { type: ['integer', 'null'] },
            descripcion_presentacion: {
              type: 'string',
              description: 'Lo que compró: Unidad, Caja, Docena...',
            },
            factor: {
              type: ['number', 'null'],
              description:
                'Cuántas unidades sueltas trae lo comprado (Unidad = 1); null si no dijo cuántas trae una caja',
            },
            cantidad: { type: 'number' },
            total_linea: { type: ['number', 'null'] },
            precio_unitario: { type: ['number', 'null'] },
            presentaciones_venta: { type: 'array', items: PRESENTACION_VENTA },
          },
          required: ['nombre', 'cantidad'],
        },
      },
      total_factura: { type: ['number', 'null'] },
    },
    ['lineas'],
  ),
  fn(
    'resumen_negocio',
    'Resumen de ventas, ganancias, gastos, mermas, productos más vendidos y productos sin stock o por revisar para un período.',
    {
      periodo: {
        type: 'string',
        enum: ['hoy', 'ayer', 'semana', 'mes'],
        description: 'Período a consultar (por defecto "hoy")',
      },
    },
  ),
  fn(
    'ver_deudas',
    'Consulta las deudas (cuentas por pagar) con proveedores: id, proveedor, saldo pendiente y monto original.',
    {
      proveedor: {
        type: ['string', 'null'],
        description: 'Filtrar por nombre de proveedor (opcional)',
      },
      incluir_pagadas: {
        type: 'boolean',
        description: 'true para incluir deudas ya saldadas (default false)',
      },
    },
  ),
  fn(
    'listar_categorias_gasto',
    'Lista las categorías de gastos disponibles (id y nombre) para registrar gastos operativos.',
    {},
  ),
  fn(
    'proponer_categoria',
    'Propone crear una categoría nueva de productos. NO guarda: la dueña confirma con un botón.',
    {
      nombre: { type: 'string', description: 'Nombre de la categoría nueva' },
    },
    ['nombre'],
  ),
  fn(
    'proponer_edicion_producto',
    'Propone editar un producto existente: renombrar, cambiar categoría, marcar revisado, editar una presentación (precio, descripción, factor o código de barras) o agregar una nueva presentación. NO guarda: la dueña confirma con un botón. Usa buscar_productos primero para obtener producto_id y presentacion_id.',
    {
      producto_id: { type: 'integer' },
      nombre: { type: ['string', 'null'] },
      categoria_id: {
        type: ['integer', 'null'],
        description: 'Solo un id existente de CATEGORÍAS',
      },
      marcar_revisado: {
        type: 'boolean',
        description: 'true para quitar la marca "Por revisar"',
      },
      editar_presentacion: {
        type: ['object', 'null'],
        properties: {
          presentacion_id: { type: 'integer' },
          descripcion: { type: ['string', 'null'] },
          precio_venta: { type: ['number', 'null'] },
          factor: { type: ['number', 'null'] },
          codigo_barras: { type: ['string', 'null'] },
          quitar_codigo: { type: 'boolean' },
        },
        required: ['presentacion_id'],
      },
      nueva_presentacion: {
        type: ['object', 'null'],
        properties: {
          descripcion: { type: 'string' },
          factor: { type: 'number' },
          precio_venta: { type: 'number' },
          codigo_barras: { type: ['string', 'null'] },
        },
        required: ['descripcion', 'factor', 'precio_venta'],
      },
    },
    ['producto_id'],
  ),
  fn(
    'proponer_gasto',
    'Propone registrar un gasto operativo (luz, agua, bolsas, transporte, etc.). NO guarda: la dueña confirma con un botón.',
    {
      descripcion: {
        type: ['string', 'null'],
        description: 'Concepto del gasto',
      },
      monto: { type: ['number', 'null'], description: 'Monto en dólares' },
      origen_fondos: {
        type: ['string', 'null'],
        enum: [...ORIGENES_FONDO_SIMPLE, null],
        description: 'GAVETA (requiere caja abierta) o BOVEDA; null si falta',
      },
      categoria_gasto_id: {
        type: ['integer', 'null'],
        description:
          'Solo un id de listar_categorias_gasto; null = queda en "Otros"',
      },
    },
  ),
  fn(
    'proponer_abono',
    'Propone registrar un abono a una deuda con proveedor. NO guarda: la dueña confirma con un botón. Usa ver_deudas primero para obtener cuenta_id.',
    {
      cuenta_id: { type: ['integer', 'null'] },
      monto: { type: ['number', 'null'], description: 'Monto a abonar' },
      origen: {
        type: ['string', 'null'],
        enum: [...ORIGENES_FONDO_SIMPLE, null],
        description: 'GAVETA o BOVEDA; null si no lo dijo',
      },
      nota: { type: ['string', 'null'] },
    },
  ),
  fn(
    'proponer_ajuste',
    'Propone un ajuste de inventario o merma (quebrado, vencido, robo, faltante o sobrante de conteo). NO guarda: la dueña confirma con un botón. Usa buscar_productos primero para obtener producto_id.',
    {
      producto_id: { type: ['integer', 'null'] },
      cantidad: {
        type: ['number', 'null'],
        description: 'Cantidad en unidades base',
      },
      tipo_ajuste: {
        type: ['string', 'null'],
        enum: [...TIPOS_AJUSTE_BOT, null],
      },
      justificacion: { type: ['string', 'null'] },
    },
  ),
  fn(
    'mostrar_menu',
    'Muestra los botones del menú (Registrar compra, Agregar producto, Ayuda). Úsala al saludar o cuando no sepas qué quiere hacer.',
    {},
  ),
];

export const NOMBRES_HERRAMIENTAS = HERRAMIENTAS.map((h) => h.function.name);

type Obj = Record<string, unknown>;

function parsear(crudo: string): Obj {
  let v: unknown;
  try {
    v = JSON.parse(crudo && crudo.trim() ? crudo : '{}');
  } catch {
    throw new Error('Los argumentos no son un JSON válido');
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) {
    throw new Error('Los argumentos deben ser un objeto');
  }
  return v as Obj;
}

function textoOpcional(v: unknown, campo: string, max: number): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') throw new Error(`${campo} debe ser texto`);
  const t = v.trim();
  if (t.length > max) throw new Error(`${campo} pasa de ${max} caracteres`);
  return t === '' ? null : t;
}

function codigoOpcional(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string' && typeof v !== 'number') {
    throw new Error('codigo_barras debe ser texto');
  }
  const t = String(v).trim();
  if (t.length > 50) throw new Error('codigo_barras pasa de 50 caracteres');
  return t === '' ? null : t;
}

type ProductoConRelaciones = Prisma.productosGetPayload<{
  include: { categorias: true; presentaciones: true };
}>;
const cacheProductosPorMensaje = new WeakMap<
  ContextoHerramientas,
  Promise<ProductoConRelaciones[]>
>();

function obtenerProductos(
  ctx: ContextoHerramientas,
): Promise<ProductoConRelaciones[]> {
  let promesa = cacheProductosPorMensaje.get(ctx);
  if (!promesa) {
    promesa = ctx.prisma.productos.findMany({
      include: { categorias: true, presentaciones: true },
      orderBy: { id: 'asc' },
    });
    cacheProductosPorMensaje.set(ctx, promesa);
    void promesa.catch(() => {
      if (cacheProductosPorMensaje.get(ctx) === promesa) {
        cacheProductosPorMensaje.delete(ctx);
      }
    });
  }
  return promesa;
}

async function buscarProductos(a: Obj, ctx: ContextoHerramientas) {
  const texto = textoOpcional(a.texto, 'texto', 100);
  const codigoCrudo = codigoOpcional(a.codigo_barras);
  if (!texto && !codigoCrudo) {
    throw new Error('Manda "texto" o "codigo_barras"');
  }
  const codigo = codigoCrudo ? limpiarCodigoBarras(codigoCrudo) : null;
  if (codigoCrudo && !codigo) {
    throw new Error('codigo_barras debe tener solo números');
  }
  const todos = await obtenerProductos(ctx);
  const palabras = texto ? normalizarTexto(texto).split(' ') : [];
  const coincide = (nombre: string) => {
    const n = normalizarTexto(nombre);
    return palabras.every((p) => n.includes(p));
  };
  let encontrados = todos.filter(
    (p) =>
      (!codigo || p.presentaciones.some((x) => x.codigo_barras === codigo)) &&
      (palabras.length === 0 || coincide(p.nombre)),
  );
  // Sin coincidencia exacta de todas las palabras, se prueba con cualquiera (≥ 3 letras).
  if (encontrados.length === 0 && !codigo && palabras.length > 1) {
    const largas = palabras.filter((p) => p.length >= 3);
    encontrados = todos.filter((p) => {
      const n = normalizarTexto(p.nombre);
      return largas.some((w) => n.includes(w));
    });
  }
  const mostrados = encontrados.slice(0, MAX_RESULTADOS);
  const existencias = mostrados.length
    ? await ctx.prisma.lotes_inventario.groupBy({
        by: ['producto_id'],
        where: { producto_id: { in: mostrados.map((p) => p.id) } },
        _sum: { cantidad_disponible: true },
      })
    : [];
  const stock = new Map(
    existencias.map((e) => [
      e.producto_id,
      Number(e._sum.cantidad_disponible ?? 0),
    ]),
  );
  return {
    total: encontrados.length,
    mostrados: mostrados.length,
    resultados: mostrados.map((p) => ({
      id: p.id,
      nombre: p.nombre,
      activo: p.activo,
      por_revisar: p.por_revisar,
      categoria: p.categorias?.nombre ?? null,
      existencias: stock.get(p.id) ?? 0,
      presentaciones: p.presentaciones.map((x) => ({
        id: x.id,
        descripcion: x.descripcion,
        factor: Number(x.factor_conversion),
        precio_venta: Number(x.precio_venta),
        codigo_barras: x.codigo_barras,
      })),
    })),
  };
}

async function buscarProveedores(a: Obj, ctx: ContextoHerramientas) {
  const texto = textoOpcional(a.texto, 'texto', 100);
  const filas = await ctx.prisma.compras_inventario.groupBy({
    by: ['proveedor'],
    _count: { _all: true },
    _max: { fecha: true },
    orderBy: { _max: { fecha: 'desc' } },
    take: 300,
  });
  const n = texto ? normalizarTexto(texto) : '';
  const filtradas = filas.filter(
    (f) => !n || normalizarTexto(f.proveedor).includes(n),
  );
  return {
    total: filtradas.length,
    proveedores: filtradas.slice(0, MAX_RESULTADOS).map((f) => ({
      nombre: f.proveedor,
      compras: f._count._all,
      ultima_compra: f._max.fecha?.toISOString().slice(0, 10) ?? null,
    })),
  };
}

async function estadoCaja(ctx: ContextoHerramientas) {
  const turno = await ctx.prisma.cajas_turnos.findFirst({
    where: { estado: 'ABIERTA' },
    select: { efectivo_esperado: true },
  });
  let boveda: number | null = null;
  try {
    boveda = Number(await saldoBovedaDerivado(ctx.prisma));
  } catch {
    boveda = null;
  }
  return {
    turno_abierto: !!turno,
    gaveta: turno ? Number(turno.efectivo_esperado ?? 0) : null,
    boveda,
  };
}

const NOMBRE_PROPUESTA: Record<Propuesta['tipo'], string> = {
  compra: 'una compra',
  producto: 'un producto',
  categoria: 'una categoría',
  editar_producto: 'una edición de producto',
  gasto: 'un gasto',
  abono: 'un abono',
  ajuste: 'un ajuste de inventario',
};

const MSG_OTRA_PROPUESTA = (otra: Propuesta['tipo']) =>
  `Ya hay ${NOMBRE_PROPUESTA[otra]} a medias. Dile a la dueña que la termine (Sí, guardar) o toque Cancelar antes de empezar otra cosa.`;

function conflictoOtraPropuesta(
  actual: Propuesta | null,
  esperado: Propuesta['tipo'],
): { ok: false; conflictos: string[] } | null {
  if (actual && actual.tipo !== esperado && !propuestaVacia(actual)) {
    return { ok: false, conflictos: [MSG_OTRA_PROPUESTA(actual.tipo)] };
  }
  return null;
}

function restarDias(fechaYmd: string, dias: number): string {
  const [y, m, d] = fechaYmd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d - dias));
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${dt.getUTCFullYear()}-${p2(dt.getUTCMonth() + 1)}-${p2(dt.getUTCDate())}`;
}

async function resumenNegocio(a: Obj, ctx: ContextoHerramientas) {
  if (!ctx.reportes) {
    throw new Error('Los reportes no están disponibles ahora');
  }
  const periodo = textoOpcional(a.periodo, 'periodo', 20) ?? 'hoy';
  if (!['hoy', 'ayer', 'semana', 'mes'].includes(periodo)) {
    throw new Error('periodo debe ser hoy, ayer, semana o mes');
  }
  const zona = zonaHorariaNegocio();
  const ahora = new Date();
  const hoy = hoyEnZona(ahora, zona);
  const diaDesde =
    periodo === 'hoy'
      ? hoy
      : periodo === 'ayer'
        ? restarDias(hoy, 1)
        : periodo === 'semana'
          ? restarDias(hoy, 6)
          : primerDiaDelMesEnZona(ahora, zona);
  const diaHasta = periodo === 'ayer' ? restarDias(hoy, 1) : hoy;
  const desde = limitesDelDia(diaDesde, zona).inicio;
  const hasta = limitesDelDia(diaHasta, zona).fin;

  const [estado, top, productos] = await Promise.all([
    ctx.reportes.getEstadoResultados(desde, hasta),
    ctx.reportes.getProductosTop(desde, hasta, 5),
    obtenerProductos(ctx),
  ]);
  const activos = productos.filter((p) => p.activo);
  const idsActivos = activos.map((p) => p.id);
  const stockRows = idsActivos.length
    ? await ctx.prisma.lotes_inventario.groupBy({
        by: ['producto_id'],
        where: { producto_id: { in: idsActivos } },
        _sum: { cantidad_disponible: true },
      })
    : [];
  const stockMap = new Map(
    stockRows.map((r) => [
      r.producto_id,
      Number(r._sum.cantidad_disponible ?? 0),
    ]),
  );
  const sinStock = activos
    .filter((p) => (stockMap.get(p.id) ?? 0) <= 0)
    .slice(0, 10)
    .map((p) => p.nombre);
  const porRevisar = activos.filter((p) => p.por_revisar).length;

  const ingresoNeto =
    Math.round(
      (Number(estado.ingreso_bruto_ventas) - Number(estado.devoluciones)) * 100,
    ) / 100;

  return {
    periodo,
    desde: diaDesde,
    hasta: diaHasta,
    ventas_completadas: estado.total_ventas_completadas,
    ingreso_neto: ingresoNeto,
    devoluciones: Number(estado.devoluciones),
    costo_ventas: Number(estado.costo_de_ventas_fifo),
    utilidad_bruta: Number(estado.utilidad_bruta),
    gastos_operativos: Number(estado.gastos_operativos),
    mermas: Number(estado.mermas_inventario),
    utilidad_neta: Number(estado.utilidad_neta),
    ticket_promedio: Number(estado.ticket_promedio),
    top_productos: top.map((t) => ({
      nombre: t.nombre,
      unidades: Number(t.unidades_vendidas),
      ingreso: Number(t.ingreso),
    })),
    productos_por_revisar: porRevisar,
    productos_sin_stock: sinStock,
  };
}

async function verDeudas(a: Obj, ctx: ContextoHerramientas) {
  const proveedor = textoOpcional(a.proveedor, 'proveedor', 100);
  const incluirPagadas = a.incluir_pagadas === true;
  const cuentas = await ctx.prisma.cuentas_por_pagar.findMany({
    where: incluirPagadas ? undefined : { saldo_pendiente: { gt: 0 } },
    orderBy: [{ fecha_creacion: 'asc' }, { id: 'asc' }],
    take: 100,
  });
  const filtro = proveedor ? normalizarTexto(proveedor) : '';
  const filtradas = cuentas.filter(
    (c) => !filtro || normalizarTexto(c.acreedor).includes(filtro),
  );
  const totalAdeudado =
    Math.round(
      filtradas.reduce((s, c) => s + Number(c.saldo_pendiente), 0) * 100,
    ) / 100;
  return {
    total_deudas: filtradas.length,
    total_adeudado: totalAdeudado,
    deudas: filtradas.slice(0, MAX_RESULTADOS).map((c) => ({
      id: c.id,
      compra_id: c.compra_id,
      acreedor: c.acreedor,
      saldo_pendiente: Number(c.saldo_pendiente),
      monto_deuda: Number(c.monto_deuda),
      fecha: c.fecha_creacion?.toISOString().slice(0, 10) ?? null,
    })),
  };
}

async function listarCategoriasGasto(ctx: ContextoHerramientas) {
  const filas = await ctx.prisma.categorias_gastos.findMany({
    orderBy: { nombre: 'asc' },
    select: { id: true, nombre: true },
  });
  return { categorias_gasto: filas };
}

async function registrarOperacion(
  propuesta: PropuestaOperacion,
  ctx: ContextoHerramientas,
  advertencias: string[] = [],
) {
  ctx.propuesta = propuesta;
  ctx.tocada = true;
  const datos = await cargarDatosOperacion(ctx.prisma, propuesta);
  const ev = evaluarOperacion(propuesta, ctx.catalogo, datos);
  return {
    ok: true,
    completo: ev.completo,
    faltantes: ev.faltantes,
    avisos: [...ev.avisos, ...advertencias],
    conflictos: ev.conflictos,
  };
}

async function proponerCategoria(a: Obj, ctx: ContextoHerramientas) {
  const choque = conflictoOtraPropuesta(ctx.propuesta, 'categoria');
  if (choque) return choque;
  const borrador = validarArgsCategoria(a);
  return registrarOperacion({ tipo: 'categoria', borrador }, ctx);
}

async function proponerEdicionProducto(a: Obj, ctx: ContextoHerramientas) {
  const choque = conflictoOtraPropuesta(ctx.propuesta, 'editar_producto');
  if (choque) return choque;
  const { borrador, advertencias } = validarArgsEdicionProducto(a, (id) =>
    ctx.catalogo.tieneCategoria(id),
  );
  return registrarOperacion(
    { tipo: 'editar_producto', borrador },
    ctx,
    advertencias,
  );
}

async function proponerGasto(a: Obj, ctx: ContextoHerramientas) {
  const choque = conflictoOtraPropuesta(ctx.propuesta, 'gasto');
  if (choque) return choque;
  const borrador = validarArgsGasto(a);
  return registrarOperacion({ tipo: 'gasto', borrador }, ctx);
}

async function proponerAbono(a: Obj, ctx: ContextoHerramientas) {
  const choque = conflictoOtraPropuesta(ctx.propuesta, 'abono');
  if (choque) return choque;
  const borrador = validarArgsAbono(a);
  return registrarOperacion({ tipo: 'abono', borrador }, ctx);
}

async function proponerAjuste(a: Obj, ctx: ContextoHerramientas) {
  const choque = conflictoOtraPropuesta(ctx.propuesta, 'ajuste');
  if (choque) return choque;
  const borrador = validarArgsAjuste(a);
  return registrarOperacion({ tipo: 'ajuste', borrador }, ctx);
}

function proponerProducto(a: Obj, ctx: ContextoHerramientas) {
  const choque = conflictoOtraPropuesta(ctx.propuesta, 'producto');
  if (choque) return choque;
  const { borrador, advertencias } = validarArgsProducto(a, (id) =>
    ctx.catalogo.tieneCategoria(id),
  );
  ctx.propuesta = { tipo: 'producto', borrador };
  ctx.tocada = true;
  const ev = evaluarProducto(borrador, ctx.catalogo);
  return {
    ok: true,
    completo: ev.completo,
    faltantes: ev.faltantes,
    avisos: [...ev.avisos, ...advertencias],
    conflictos: ev.conflictos,
  };
}

async function proponerCompra(a: Obj, ctx: ContextoHerramientas) {
  const choque = conflictoOtraPropuesta(ctx.propuesta, 'compra');
  if (choque) return choque;
  const v = validarObjetoModelo(a, ctx.catalogo);
  if (!v.ok) throw new Error(v.error);
  const previo =
    ctx.propuesta?.tipo === 'compra' && !propuestaVacia(ctx.propuesta)
      ? ctx.propuesta.borrador
      : null;
  // Las preguntas son del modelo en su texto: la propuesta no las guarda.
  const nuevo = await ctx.aplicarAlias(
    { ...v.borrador, preguntas: [] },
    previo,
  );
  const unido = unirBorradores(previo, nuevo);
  ctx.propuesta = { tipo: 'compra', borrador: unido };
  ctx.tocada = true;
  const ev = evaluarBorrador(unido, ctx.catalogo);
  return {
    ok: true,
    completo: ev.completo,
    faltantes: ev.faltantes,
    avisos: [...ev.avisos, ...v.advertencias],
    conflictos: ev.conflictos,
  };
}

/**
 * Ejecuta una herramienta y devuelve el resultado como JSON de texto. Los
 * errores de argumentos o de la base vuelven como `{ ok: false, error }` para
 * que el modelo se corrija; nunca se lanzan ni se devuelven secretos.
 */
export async function ejecutarHerramienta(
  nombre: string,
  argumentos: string,
  ctx: ContextoHerramientas,
): Promise<string> {
  let resultado: unknown;
  try {
    const a = parsear(argumentos);
    switch (nombre) {
      case 'buscar_productos':
        resultado = await buscarProductos(a, ctx);
        break;
      case 'listar_categorias':
        resultado = { categorias: ctx.catalogo.categorias };
        break;
      case 'buscar_proveedores':
        resultado = await buscarProveedores(a, ctx);
        break;
      case 'estado_caja':
        resultado = await estadoCaja(ctx);
        break;
      case 'resumen_negocio':
        resultado = await resumenNegocio(a, ctx);
        break;
      case 'ver_deudas':
        resultado = await verDeudas(a, ctx);
        break;
      case 'listar_categorias_gasto':
        resultado = await listarCategoriasGasto(ctx);
        break;
      case 'proponer_producto':
        resultado = proponerProducto(a, ctx);
        break;
      case 'proponer_compra':
        resultado = await proponerCompra(a, ctx);
        break;
      case 'proponer_categoria':
        resultado = await proponerCategoria(a, ctx);
        break;
      case 'proponer_edicion_producto':
        resultado = await proponerEdicionProducto(a, ctx);
        break;
      case 'proponer_gasto':
        resultado = await proponerGasto(a, ctx);
        break;
      case 'proponer_abono':
        resultado = await proponerAbono(a, ctx);
        break;
      case 'proponer_ajuste':
        resultado = await proponerAjuste(a, ctx);
        break;
      case 'mostrar_menu':
        ctx.mostrarMenu = true;
        resultado = { ok: true };
        break;
      default:
        resultado = { ok: false, error: `No existe la herramienta ${nombre}` };
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : '';
    resultado = {
      ok: false,
      error:
        msg &&
        msg.length <= 200 &&
        !/prisma|postgres|database|invocation/i.test(msg)
          ? msg
          : 'No pude consultar eso ahora',
    };
  }
  const texto = JSON.stringify(resultado);
  return texto.length > MAX_RESPUESTA
    ? JSON.stringify({ ok: false, error: 'La respuesta era demasiado larga' })
    : texto;
}
