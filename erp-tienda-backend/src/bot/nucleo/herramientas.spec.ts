/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call -- dobles de prueba con datos JSON sin tipo */
import { Catalogo } from './catalogo';
import {
  ContextoHerramientas,
  ejecutarHerramienta,
  MAX_RESULTADOS,
} from './herramientas';
import { filaProducto, PrismaFalso } from './falsos.spec';

function contexto(prisma = new PrismaFalso()): {
  ctx: ContextoHerramientas;
  prisma: PrismaFalso;
} {
  const ctx: ContextoHerramientas = {
    prisma: prisma as never,
    catalogo: new Catalogo([], [{ id: 7, nombre: 'Bebidas' }]),
    propuesta: null,
    tocada: false,
    mostrarMenu: false,
    aplicarAlias: (nuevo) => Promise.resolve(nuevo),
  };
  return { ctx, prisma };
}
const llamar = async (
  nombre: string,
  args: unknown,
  ctx: ContextoHerramientas,
) =>
  JSON.parse(
    await ejecutarHerramienta(
      nombre,
      typeof args === 'string' ? args : JSON.stringify(args),
      ctx,
    ),
  ) as Record<string, any>;

describe('buscar_productos', () => {
  const montar = () => {
    const { ctx, prisma } = contexto();
    prisma.productosFila = [
      filaProducto(1, 'Coca-Cola 600 ml', [
        {
          id: 10,
          descripcion: 'Unidad',
          factor: 1,
          precio: 0.7,
          codigo: '7501',
        },
        { id: 11, descripcion: 'Caja', factor: 24, precio: 15 },
      ]),
      filaProducto(2, 'Frijol rojo', [
        { id: 20, descripcion: 'Libra', factor: 1, precio: 1 },
      ]),
      filaProducto(
        3,
        'Jabón Zote',
        [{ id: 30, descripcion: 'Barra', factor: 1, precio: 1 }],
        {
          activo: false,
          por_revisar: true,
          categorias: { id: 9, nombre: 'Por revisar' },
        },
      ),
    ];
    prisma.stock.set(1, 30);
    return ctx;
  };

  it('busca por nombre sin importar mayúsculas ni tildes', async () => {
    const r = await llamar(
      'buscar_productos',
      { texto: 'JABON zote' },
      montar(),
    );
    expect(r.total).toBe(1);
    expect(r.resultados[0]).toMatchObject({
      id: 3,
      activo: false,
      por_revisar: true,
      categoria: 'Por revisar',
      existencias: 0,
    });
  });

  it('devuelve presentaciones con factor, precio, código y las existencias', async () => {
    const r = await llamar('buscar_productos', { texto: 'coca' }, montar());
    expect(r.resultados[0]).toEqual({
      id: 1,
      nombre: 'Coca-Cola 600 ml',
      activo: true,
      por_revisar: false,
      categoria: 'Bebidas',
      existencias: 30,
      presentaciones: [
        {
          id: 10,
          descripcion: 'Unidad',
          factor: 1,
          precio_venta: 0.7,
          codigo_barras: '7501',
        },
        {
          id: 11,
          descripcion: 'Caja',
          factor: 24,
          precio_venta: 15,
          codigo_barras: null,
        },
      ],
    });
  });

  it('busca por código de barras exacto (texto o número) y cachea catálogo por mensaje', async () => {
    const { ctx, prisma } = contexto();
    prisma.productosFila = [
      filaProducto(1, 'Coca-Cola 600 ml', [
        {
          id: 10,
          descripcion: 'Unidad',
          factor: 1,
          precio: 0.7,
          codigo: '7501',
        },
      ]),
    ];
    const espia = jest.spyOn(prisma.productos, 'findMany');
    const r1 = await llamar('buscar_productos', { codigo_barras: '7501' }, ctx);
    const r2 = await llamar('buscar_productos', { codigo_barras: 7501 }, ctx);
    expect(r1.resultados.map((p: { id: number }) => p.id)).toEqual([1]);
    expect(r2.resultados.map((p: { id: number }) => p.id)).toEqual([1]);
    expect(espia).toHaveBeenCalledTimes(1);
  });

  it('sin coincidencia de todas las palabras prueba con alguna', async () => {
    const r = await llamar(
      'buscar_productos',
      { texto: 'frijol negro' },
      montar(),
    );
    expect(r.resultados.map((p: { id: number }) => p.id)).toEqual([2]);
  });

  it('limita a 15 resultados e informa el total', async () => {
    const { ctx, prisma } = contexto();
    prisma.productosFila = Array.from({ length: 40 }, (_, i) =>
      filaProducto(i + 1, `Galleta ${i}`, [
        { id: 100 + i, descripcion: 'Unidad', factor: 1, precio: 0.5 },
      ]),
    );
    const r = await llamar('buscar_productos', { texto: 'galleta' }, ctx);
    expect(r.total).toBe(40);
    expect(r.mostrados).toBe(MAX_RESULTADOS);
    expect(r.resultados).toHaveLength(MAX_RESULTADOS);
  });

  it('valida los argumentos', async () => {
    const { ctx } = contexto();
    expect((await llamar('buscar_productos', {}, ctx)).ok).toBe(false);
    expect((await llamar('buscar_productos', { texto: 5 }, ctx)).ok).toBe(
      false,
    );
    expect(
      (await llamar('buscar_productos', { codigo_barras: 'abc' }, ctx)).ok,
    ).toBe(false);
    expect(
      (await llamar('buscar_productos', { texto: 'x'.repeat(101) }, ctx)).ok,
    ).toBe(false);
    expect((await llamar('buscar_productos', '{no es json', ctx)).ok).toBe(
      false,
    );
    expect((await llamar('buscar_productos', '[1]', ctx)).ok).toBe(false);
  });
});

describe('listar_categorias, buscar_proveedores y estado_caja', () => {
  it('listar_categorias devuelve id y nombre', async () => {
    const { ctx } = contexto();
    expect(await llamar('listar_categorias', {}, ctx)).toEqual({
      categorias: [{ id: 7, nombre: 'Bebidas' }],
    });
  });

  it('buscar_proveedores filtra sin tildes y limita', async () => {
    const { ctx, prisma } = contexto();
    prisma.proveedoresFila = [
      { proveedor: 'La Fuente', compras: 3, fecha: new Date('2026-11-20') },
      {
        proveedor: 'Distribuidora Ñandú',
        compras: 1,
        fecha: new Date('2026-10-01'),
      },
      ...Array.from({ length: 30 }, (_, i) => ({
        proveedor: `Proveedor ${i}`,
        compras: 1,
        fecha: new Date('2026-09-01'),
      })),
    ];
    const r = await llamar('buscar_proveedores', { texto: 'nandu' }, ctx);
    expect(r.proveedores).toEqual([
      {
        nombre: 'Distribuidora Ñandú',
        compras: 1,
        ultima_compra: '2026-10-01',
      },
    ]);
    const todos = await llamar('buscar_proveedores', {}, ctx);
    expect(todos.proveedores).toHaveLength(MAX_RESULTADOS);
    expect(todos.total).toBe(32);
  });

  it('estado_caja: sin turno abierto la gaveta es null', async () => {
    const { ctx, prisma } = contexto();
    prisma.saldoBoveda = '45.5';
    expect(await llamar('estado_caja', {}, ctx)).toEqual({
      turno_abierto: false,
      gaveta: null,
      boveda: 45.5,
    });
  });
});

describe('seguridad de las herramientas', () => {
  it('una herramienta que no existe devuelve error, no lanza', async () => {
    const { ctx } = contexto();
    const r = await llamar('guardar_compra', {}, ctx);
    expect(r.ok).toBe(false);
  });

  it('un error de la base no filtra detalles internos', async () => {
    const { ctx, prisma } = contexto();
    prisma.productos.findMany = () =>
      Promise.reject(
        new Error(
          'Invalid `prisma.productos.findMany()` invocation: password=secreto',
        ),
      );
    const r = await llamar('buscar_productos', { texto: 'coca' }, ctx);
    expect(r).toEqual({ ok: false, error: 'No pude consultar eso ahora' });
  });

  it('mostrar_menu solo marca la intención de mostrar el menú', async () => {
    const { ctx } = contexto();
    await llamar('mostrar_menu', {}, ctx);
    expect(ctx.mostrarMenu).toBe(true);
    expect(ctx.propuesta).toBeNull();
  });

  it('proponer_compra guarda la propuesta solo en memoria (sin tocar la base)', async () => {
    const { ctx, prisma } = contexto();
    const r = await llamar(
      'proponer_compra',
      { proveedor: 'La Fuente', lineas: [] },
      ctx,
    );
    expect(r).toMatchObject({ ok: true, completo: false });
    expect(ctx.tocada).toBe(true);
    expect(ctx.propuesta?.tipo).toBe('compra');
    expect(prisma.filas.size).toBe(0);
  });

  it('proponer_compra rechaza una forma inválida con el motivo', async () => {
    const { ctx } = contexto();
    const r = await llamar('proponer_compra', { lineas: 'no' }, ctx);
    expect(r.ok).toBe(false);
    expect(r.error).toContain('lineas');
    expect(ctx.propuesta).toBeNull();
  });
});
