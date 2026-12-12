import { BorradorProducto } from './borrador-producto';
import { Catalogo } from './catalogo';
import { evaluarProducto, respuestaProducto } from './resumen-producto';

const catalogo = new Catalogo(
  [
    {
      id: 1,
      productoId: 10,
      producto: 'Pepsi 600 ml',
      descripcion: 'Unidad',
      factor: 1,
      precio: 0.7,
      codigo: '7501',
    },
  ],
  [{ id: 7, nombre: 'Bebidas' }],
);

const pres = (extra: Record<string, unknown> = {}) => ({
  descripcion: 'Unidad',
  factor: 1,
  precio_venta: 0.5 as number | null,
  codigo_barras: null as string | null,
  ...extra,
});
const producto = (extra: Partial<BorradorProducto> = {}): BorradorProducto => ({
  nombre: 'Fanta',
  categoria_id: null,
  presentaciones: [pres()],
  ...extra,
});

describe('evaluación de la propuesta de producto', () => {
  it('sin nombre ni presentaciones faltan los obligatorios', () => {
    const ev = evaluarProducto(
      { nombre: null, categoria_id: null, presentaciones: [] },
      catalogo,
    );
    expect(ev.faltantes).toEqual([
      '¿Cómo se llama el producto?',
      '¿Cómo lo vendes y a qué precio? (por ejemplo, unidad a $0.75)',
    ]);
    expect(ev.completo).toBe(false);
  });

  it('con nombre y precio está completo aunque falten los opcionales', () => {
    const ev = evaluarProducto(producto(), catalogo);
    expect(ev.faltantes).toEqual([]);
    expect(ev.completo).toBe(true);
    expect(ev.opcionales).toEqual([
      'el código de barras',
      'la categoría',
      'otra presentación (por ejemplo, paquete de 3)',
    ]);
  });

  it('un precio faltante en una presentación se pregunta por su nombre', () => {
    const ev = evaluarProducto(
      producto({
        presentaciones: [
          pres(),
          pres({ descripcion: 'Paquete de 3', factor: 3, precio_venta: null }),
        ],
      }),
      catalogo,
    );
    expect(ev.faltantes).toEqual(['¿A qué precio vendes «Paquete de 3»?']);
  });

  it('el resumen separa "Me falta:" de "Si lo tienes, también:"', () => {
    const r = respuestaProducto(
      producto({ presentaciones: [pres({ precio_venta: null })] }),
      catalogo,
    );
    expect(r.texto).toContain('Me falta:\n- ¿A qué precio lo vendes?');
    expect(r.texto).toContain('Si lo tienes, también: el código de barras');
    expect(r.texto).not.toContain('¿Lo guardo?');
    expect(r.botones?.flat().map((b) => b.datos)).toEqual(['cancelar']);
  });

  it('muestra cada presentación con su precio', () => {
    const r = respuestaProducto(
      producto({
        categoria_id: 7,
        presentaciones: [
          pres(),
          pres({ descripcion: 'Paquete de 3', factor: 3, precio_venta: 1.3 }),
        ],
      }),
      catalogo,
    );
    expect(r.texto).toContain('Categoría: Bebidas');
    expect(r.texto).toContain('Se vende: Unidad a $0.50');
    expect(r.texto).toContain('Se vende: Paquete de 3 (3 unidades) a $1.30');
  });

  it('código repetido es conflicto: no hay botón guardar', () => {
    const r = respuestaProducto(
      producto({ presentaciones: [pres({ codigo_barras: '7501' })] }),
      catalogo,
    );
    expect(r.texto).toContain('Ese código de barras ya es de «Pepsi 600 ml»');
    expect(r.botones?.flat().map((b) => b.datos)).toEqual([
      'quitarcodigo',
      'cancelar',
    ]);
  });

  it('el mismo código en dos presentaciones es conflicto', () => {
    const ev = evaluarProducto(
      producto({
        presentaciones: [
          pres({ codigo_barras: '999' }),
          pres({ descripcion: 'Caja', factor: 24, codigo_barras: '999' }),
        ],
      }),
      catalogo,
    );
    expect(ev.conflictos).toEqual([
      'El mismo código de barras está en dos presentaciones',
    ]);
  });

  it('nombre repetido solo avisa y deja guardar', () => {
    const r = respuestaProducto(
      producto({ nombre: 'pepsi 600  ML' }),
      catalogo,
    );
    expect(r.texto).toContain(
      'Ya tienes «Pepsi 600 ml» a $0.70; si es otro, guárdalo igual.',
    );
    expect(r.botones?.flat()[0].datos).toMatch(/^guardarp:/);
  });
});
