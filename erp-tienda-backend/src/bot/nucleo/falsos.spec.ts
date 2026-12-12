/**
 * Falsos compartidos por las pruebas del núcleo (Prisma en memoria e IA con
 * guion). Es un `.spec.ts` para que no entre al build; la prueba de abajo solo
 * comprueba el guion.
 */
import { BotNucleoService } from './bot-nucleo.service';
import type {
  HerramientaLlm,
  MensajeLlm,
  OpcionesLlm,
  RespuestaChat,
} from './llm/cliente-llm';
import type { RespuestaBot } from './contrato';

type Fila = Record<string, any>;

/** Prisma en memoria: solo lo que el núcleo y sus herramientas tocan. */
export class PrismaFalso {
  filas = new Map<string, Fila>();
  rol = 'ADMIN';
  /** Productos con `categorias` y `presentaciones` incluidas. */
  productosFila: Fila[] = [];
  categoriasFila: { id: number; nombre: string }[] = [];
  categoriasGastoFila: { id: number; nombre: string }[] = [];
  cuentasFila: Fila[] = [];
  lotesFila: Fila[] = [];
  movimientosFila: Fila[] = [];
  ajustesFila: Fila[] = [];
  /** Existencias por producto_id. */
  stock = new Map<number, number>();
  proveedoresFila: { proveedor: string; compras: number; fecha: Date }[] = [];
  turnoAbierto: { efectivo_esperado: string } | null = null;
  saldoBoveda: string | number = 0;

  usuarios = {
    findUnique: () => Promise.resolve({ rol: this.rol, activo: true }),
  };
  categorias = { findMany: () => Promise.resolve(this.categoriasFila) };
  categorias_gastos = {
    findMany: () => Promise.resolve(this.categoriasGastoFila),
    findUnique: ({ where }: { where: { id: number } }) =>
      Promise.resolve(
        this.categoriasGastoFila.find((c) => c.id === where.id) ?? null,
      ),
  };
  cuentas_por_pagar = {
    findMany: ({
      where,
    }: { where?: { saldo_pendiente?: { gt: number } } } = {}) =>
      Promise.resolve(
        where?.saldo_pendiente?.gt !== undefined
          ? this.cuentasFila.filter(
              (c) => Number(c.saldo_pendiente) > where.saldo_pendiente!.gt,
            )
          : this.cuentasFila,
      ),
    findUnique: ({ where }: { where: { id: number } }) =>
      Promise.resolve(this.cuentasFila.find((c) => c.id === where.id) ?? null),
  };
  productos = {
    findMany: () => Promise.resolve(this.productosFila),
    findUnique: ({ where }: { where: { id: number } }) =>
      Promise.resolve(
        this.productosFila.find((p) => p.id === where.id) ?? null,
      ),
  };
  lotes_inventario = {
    groupBy: ({ where }: { where: { producto_id: { in: number[] } } }) =>
      Promise.resolve(
        where.producto_id.in
          .filter((id) => this.stock.has(id))
          .map((id) => ({
            producto_id: id,
            _sum: { cantidad_disponible: this.stock.get(id) },
          })),
      ),
    aggregate: ({ where }: { where: { producto_id: number } }) =>
      Promise.resolve({
        _sum: {
          cantidad_disponible: this.stock.get(where.producto_id) ?? 0,
        },
      }),
    count: ({ where }: { where: { producto_id: number } }) =>
      Promise.resolve(
        this.lotesFila.filter((l) => l.producto_id === where.producto_id)
          .length || (this.stock.has(where.producto_id) ? 1 : 0),
      ),
    findMany: ({ where }: { where: { producto_id: number } }) =>
      Promise.resolve(
        this.lotesFila.filter(
          (l) =>
            l.producto_id === where.producto_id &&
            Number(l.cantidad_disponible) > 0,
        ),
      ),
  };
  movimientos_financieros = {
    findUnique: ({ where }: { where: { id: number } }) =>
      Promise.resolve(
        this.movimientosFila.find((m) => m.id === where.id) ?? null,
      ),
  };
  ajustes_inventario = {
    findUnique: ({ where }: { where: { id: number } }) =>
      Promise.resolve(this.ajustesFila.find((a) => a.id === where.id) ?? null),
  };
  compras_inventario = {
    groupBy: () =>
      Promise.resolve(
        this.proveedoresFila.map((p) => ({
          proveedor: p.proveedor,
          _count: { _all: p.compras },
          _max: { fecha: p.fecha },
        })),
      ),
  };
  cajas_turnos = {
    findFirst: () => Promise.resolve(this.turnoAbierto),
  };
  $queryRaw = () => Promise.resolve([{ saldo: this.saldoBoveda }]);
  bot_conversaciones = {
    findUnique: ({ where }: { where: { chat_id: string } }) =>
      Promise.resolve(this.filas.get(where.chat_id) ?? null),
    upsert: ({
      where,
      create,
      update,
    }: {
      where: { chat_id: string };
      create: Fila;
      update: Fila;
    }) => {
      const previa = this.filas.get(where.chat_id);
      this.filas.set(where.chat_id, {
        ...(previa ?? create),
        ...(previa ? update : {}),
        actualizado_en: new Date(),
      });
      return Promise.resolve();
    },
    deleteMany: ({ where }: { where: { chat_id: string } }) => {
      const n = this.filas.delete(where.chat_id) ? 1 : 0;
      return Promise.resolve({ count: n });
    },
    updateMany: ({
      where,
      data,
    }: {
      where: { chat_id: string; estado?: string };
      data: Fila;
    }) => {
      const f = this.filas.get(where.chat_id);
      if (!f || (where.estado && f.estado !== where.estado)) {
        return Promise.resolve({ count: 0 });
      }
      Object.assign(f, data, { actualizado_en: new Date() });
      return Promise.resolve({ count: 1 });
    },
  };

  /** Memoria v2 guardada para el chat (o undefined). */
  memoria(chatId = 'chat-1'): any {
    return this.filas.get(chatId)?.borrador;
  }
}

// ── IA con guion ─────────────────────────────────────────────────────────────

export const dice = (texto: string): RespuestaChat => ({
  texto,
  llamadas: [],
});

let contador = 0;
export const llama = (
  nombre: string,
  args: Record<string, unknown> = {},
  texto: string | null = null,
): RespuestaChat => ({
  texto,
  llamadas: [
    {
      id: `llamada_${++contador}`,
      nombre,
      argumentos: JSON.stringify(args),
    },
  ],
});

export interface Montaje {
  bot: BotNucleoService;
  prisma: PrismaFalso;
  /** Cada llamada al modelo: los mensajes que recibió. */
  llamadas: MensajeLlm[][];
  opciones: OpcionesLlm[];
  herramientas: HerramientaLlm[][];
  /** Guion: respuestas del modelo en orden (o un error). */
  cola: (RespuestaChat | Error)[];
  productos: {
    create: jest.Mock;
    createRapido: jest.Mock;
    createPorRevisar: jest.Mock;
    update: jest.Mock;
    findOne: jest.Mock;
    remove: jest.Mock;
  };
  compras: { create: jest.Mock; anular: jest.Mock };
  categorias: { create: jest.Mock; remove: jest.Mock };
  presentaciones: { create: jest.Mock; update: jest.Mock };
  movimientos: { create: jest.Mock; anular: jest.Mock };
  cuentas: { abonar: jest.Mock };
  ajustes: { create: jest.Mock; anular: jest.Mock };
  reportes: { getEstadoResultados: jest.Mock; getProductosTop: jest.Mock };
  msg: (texto: string) => Promise<RespuestaBot>;
  accion: (datos: string) => Promise<RespuestaBot>;
}

export function montar(): Montaje {
  const prisma = new PrismaFalso();
  const llamadas: MensajeLlm[][] = [];
  const opciones: OpcionesLlm[] = [];
  const herramientas: HerramientaLlm[][] = [];
  const cola: (RespuestaChat | Error)[] = [];
  const llm = {
    chat: (m: MensajeLlm[], h: HerramientaLlm[], o: OpcionesLlm) => {
      // Se copia: el agente sigue agregando mensajes al mismo arreglo.
      llamadas.push([...m]);
      herramientas.push(h);
      opciones.push(o);
      const s = cola.shift();
      if (s === undefined) return Promise.reject(new Error('sin guion'));
      return s instanceof Error ? Promise.reject(s) : Promise.resolve(s);
    },
  };
  const alias = {
    masUsados: () => Promise.resolve([]),
    buscarExactos: () => Promise.resolve(new Map()),
    buscarUnidadesPaquete: () => Promise.resolve(new Map()),
    registrar: () => Promise.resolve(),
  };
  const productos = {
    create: jest.fn(),
    createRapido: jest.fn(),
    createPorRevisar: jest.fn(),
    update: jest.fn(),
    findOne: jest.fn((id: number) =>
      Promise.resolve(
        prisma.productosFila.find((p) => p.id === id) ?? {
          id,
          nombre: 'Producto',
        },
      ),
    ),
    remove: jest.fn(),
  };
  const compras = { create: jest.fn(), anular: jest.fn() };
  const categorias = { create: jest.fn(), remove: jest.fn() };
  const presentaciones = { create: jest.fn(), update: jest.fn() };
  const movimientos = { create: jest.fn(), anular: jest.fn() };
  const cuentas = { abonar: jest.fn() };
  const ajustes = { create: jest.fn(), anular: jest.fn() };
  const reportes = {
    getEstadoResultados: jest.fn().mockResolvedValue({
      total_ventas_completadas: 0,
      ingreso_bruto_ventas: 0,
      devoluciones: 0,
      costo_de_ventas_fifo: 0,
      utilidad_bruta: 0,
      gastos_operativos: 0,
      mermas_inventario: 0,
      utilidad_neta: 0,
      ticket_promedio: 0,
    }),
    getProductosTop: jest.fn().mockResolvedValue([]),
  };
  const bot = new BotNucleoService(
    prisma as never,
    compras as never,
    productos as never,
    alias as never,
    llm as never,
    categorias as never,
    presentaciones as never,
    movimientos as never,
    cuentas as never,
    ajustes as never,
    reportes as never,
  );
  const base = { chatId: 'chat-1', usuarioId: 1 };
  return {
    bot,
    prisma,
    llamadas,
    opciones,
    herramientas,
    cola,
    productos,
    compras,
    categorias,
    presentaciones,
    movimientos,
    cuentas,
    ajustes,
    reportes,
    msg: (texto) => bot.recibirMensaje({ ...base, texto }),
    accion: (datos) => bot.recibirAccion({ ...base, datos }),
  };
}

/** Un producto tal como lo devuelve Prisma con `include`. */
export function filaProducto(
  id: number,
  nombre: string,
  presentaciones: {
    id: number;
    descripcion: string;
    factor: number;
    precio: number;
    codigo?: string | null;
  }[],
  extra: Fila = {},
): Fila {
  return {
    id,
    nombre,
    activo: true,
    por_revisar: false,
    categoria_id: 1,
    categorias: { id: 1, nombre: 'Bebidas' },
    created_at: new Date(),
    presentaciones: presentaciones.map((p) => ({
      id: p.id,
      descripcion: p.descripcion,
      factor_conversion: p.factor,
      precio_venta: p.precio,
      codigo_barras: p.codigo ?? null,
    })),
    ...extra,
  };
}

describe('falsos de prueba', () => {
  it('el guion entrega las respuestas en orden y falla cuando se acaba', async () => {
    const m = montar();
    m.cola.push(dice('uno'));
    await expect(m.msg('hola amigo')).resolves.toMatchObject({ texto: 'uno' });
    const r = await m.msg('otra cosa');
    expect(r.texto).toContain('No pude leer eso');
  });
});
