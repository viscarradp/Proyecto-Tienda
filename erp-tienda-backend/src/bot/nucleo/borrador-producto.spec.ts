import {
  BorradorProducto,
  huellaProducto,
  limpiarCodigoBarras,
  pideQuitarCodigo,
  productoEstaVacio,
  productoVacio,
  validarArgsProducto,
  validarDatosProducto,
} from './borrador-producto';

const todasValidas = () => true;
const unidad = {
  descripcion: 'Unidad',
  factor: 1,
  precio_venta: 0.75,
  codigo_barras: null,
};
const producto = (extra: Partial<BorradorProducto> = {}): BorradorProducto => ({
  nombre: 'Coca-Cola 600 ml',
  categoria_id: null,
  presentaciones: [unidad],
  ...extra,
});

describe('validarArgsProducto', () => {
  it('acepta una propuesta con varias presentaciones y limpia el nombre', () => {
    const { borrador } = validarArgsProducto(
      {
        nombre: '  Coca-Cola   600 ml ',
        categoria_id: 3,
        presentaciones: [
          {
            descripcion: 'Unidad',
            factor: 1,
            precio_venta: 0.75,
            codigo_barras: '7501 0553-00075',
          },
          { descripcion: 'Paquete de 3', factor: 3, precio_venta: 2 },
        ],
      },
      todasValidas,
    );
    expect(borrador).toEqual({
      nombre: 'Coca-Cola 600 ml',
      categoria_id: 3,
      presentaciones: [
        {
          descripcion: 'Unidad',
          factor: 1,
          precio_venta: 0.75,
          codigo_barras: '7501055300075',
        },
        {
          descripcion: 'Paquete de 3',
          factor: 3,
          precio_venta: 2,
          codigo_barras: null,
        },
      ],
    });
  });

  it('el precio se redondea a 2 decimales y un precio ≤ 0 es "no lo dijo"', () => {
    const r = (precio: number) =>
      validarArgsProducto(
        {
          nombre: 'X',
          presentaciones: [
            { descripcion: 'Unidad', factor: 1, precio_venta: precio },
          ],
        },
        todasValidas,
      ).borrador.presentaciones[0].precio_venta;
    expect(r(0.755)).toBe(0.76);
    expect(r(0)).toBeNull();
    expect(r(-2)).toBeNull();
  });

  it('rechaza formas inválidas: nombre largo, precio enorme, código con letras, demasiadas presentaciones', () => {
    const pres = (extra: Record<string, unknown>) => [
      { descripcion: 'Unidad', factor: 1, ...extra },
    ];
    expect(() =>
      validarArgsProducto(
        { nombre: 'x'.repeat(151), presentaciones: pres({}) },
        todasValidas,
      ),
    ).toThrow(/150/);
    expect(() =>
      validarArgsProducto(
        { nombre: 'X', presentaciones: pres({ precio_venta: 2_000_000 }) },
        todasValidas,
      ),
    ).toThrow();
    expect(() =>
      validarArgsProducto(
        { nombre: 'X', presentaciones: pres({ codigo_barras: 'ABC123' }) },
        todasValidas,
      ),
    ).toThrow(/solo números/);
    expect(() =>
      validarArgsProducto(
        {
          nombre: 'X',
          presentaciones: Array.from({ length: 21 }, () => pres({})[0]),
        },
        todasValidas,
      ),
    ).toThrow(/máximo 20/);
    expect(() => validarArgsProducto({ nombre: 5 }, todasValidas)).toThrow();
    expect(() => validarArgsProducto('hola', todasValidas)).toThrow();
    expect(() =>
      validarArgsProducto(
        { nombre: 'X', presentaciones: [{ factor: 1 }] },
        todasValidas,
      ),
    ).toThrow(/descripcion/);
  });

  it('una categoría que no existe queda en null con una advertencia', () => {
    const r = validarArgsProducto(
      { nombre: 'X', categoria_id: 99, presentaciones: [] },
      (id) => id === 3,
    );
    expect(r.borrador.categoria_id).toBeNull();
    expect(r.advertencias).toHaveLength(1);
  });
});

describe('validarDatosProducto (lo que validaría el DTO)', () => {
  it('un producto correcto pasa', () => {
    expect(validarDatosProducto(producto())).toBeNull();
  });
  it('exige nombre, al menos una presentación y precio mayor a 0', () => {
    expect(validarDatosProducto(producto({ nombre: null }))).toMatch(/nombre/);
    expect(validarDatosProducto(producto({ nombre: '   ' }))).toMatch(/nombre/);
    expect(validarDatosProducto(producto({ presentaciones: [] }))).toMatch(
      /presentación/,
    );
    expect(
      validarDatosProducto(
        producto({ presentaciones: [{ ...unidad, precio_venta: null }] }),
      ),
    ).toMatch(/precio/);
  });
  it('precio con máximo 2 decimales y tope; nombre de más de 150', () => {
    expect(
      validarDatosProducto(
        producto({ presentaciones: [{ ...unidad, precio_venta: 0.755 }] }),
      ),
    ).toMatch(/2 decimales/);
    expect(
      validarDatosProducto(
        producto({ presentaciones: [{ ...unidad, precio_venta: 1_000_000 }] }),
      ),
    ).toMatch(/no puede pasar/);
    expect(validarDatosProducto(producto({ nombre: 'x'.repeat(151) }))).toMatch(
      /150/,
    );
  });
  it('código solo con dígitos y sin repetirse entre presentaciones', () => {
    expect(
      validarDatosProducto(
        producto({ presentaciones: [{ ...unidad, codigo_barras: '12a' }] }),
      ),
    ).toMatch(/solo números/);
    expect(
      validarDatosProducto(
        producto({
          presentaciones: [
            { ...unidad, codigo_barras: '7501' },
            {
              ...unidad,
              descripcion: 'Caja',
              factor: 24,
              codigo_barras: '7501',
            },
          ],
        }),
      ),
    ).toMatch(/dos presentaciones/);
  });
});

describe('huellaProducto', () => {
  it('son 10 hex, estable ante el orden de las claves y cambia con la propuesta', () => {
    const b = producto();
    expect(huellaProducto(b)).toMatch(/^[0-9a-f]{10}$/);
    const reordenado = JSON.parse(
      JSON.stringify(Object.fromEntries(Object.entries(b).reverse())),
    ) as BorradorProducto;
    expect(huellaProducto(reordenado)).toBe(huellaProducto(b));
    expect(
      huellaProducto(
        producto({ presentaciones: [{ ...unidad, precio_venta: 0.8 }] }),
      ),
    ).not.toBe(huellaProducto(b));
  });
  it('el botón cabe en 64 bytes', () => {
    expect(
      Buffer.byteLength(`guardarp:${huellaProducto(producto())}`),
    ).toBeLessThanOrEqual(64);
  });
});

describe('ayudas', () => {
  it('productoEstaVacio', () => {
    expect(productoEstaVacio(productoVacio())).toBe(true);
    expect(productoEstaVacio(producto())).toBe(false);
  });
  it('pideQuitarCodigo', () => {
    expect(pideQuitarCodigo('sin codigo')).toBe(true);
    expect(pideQuitarCodigo('quitale el codigo de barras')).toBe(true);
    expect(pideQuitarCodigo('el codigo es 123')).toBe(false);
  });
  it('limpiarCodigoBarras', () => {
    expect(limpiarCodigoBarras('123 456')).toBe('123456');
    expect(limpiarCodigoBarras('12x')).toBeNull();
    expect(limpiarCodigoBarras('1'.repeat(51))).toBeNull();
  });
});
