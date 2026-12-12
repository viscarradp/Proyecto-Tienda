import { Borrador, huellaBorrador, validarObjetoModelo } from './borrador';
import { Catalogo } from './catalogo';
import {
  convertirLotes,
  evaluarBorrador,
  preguntaUnidades,
  quitarPaqueteRedundante,
  respuestaBorrador,
} from './resumen';

const catalogo = new Catalogo([
  {
    id: 1,
    productoId: 10,
    producto: 'Coca-Cola',
    descripcion: 'Unidad',
    factor: 1,
    precio: 1,
    codigo: null,
  },
  {
    id: 2,
    productoId: 20,
    producto: 'Frijol',
    descripcion: 'Libra',
    factor: 1,
    precio: 1,
    codigo: null,
  },
]);

function borrador(lineas: Borrador['lineas']): Borrador {
  return {
    proveedor: 'La Fuente',
    origen_pago: 'BOVEDA',
    lineas,
    productos_nuevos: [],
    total_factura: null,
    preguntas: [],
  };
}

const linea = (extra: Partial<Borrador['lineas'][number]>) => ({
  texto_original: 'coca',
  presentacion_id: 1,
  cantidad: 2,
  paquete: null,
  total_linea: 40,
  precio_unitario: null,
  confianza: 'alta' as const,
  ...extra,
});

describe('guardia contra la doble multiplicación', () => {
  const cat = new Catalogo([
    {
      id: 5,
      productoId: 50,
      producto: 'Coca',
      descripcion: 'Caja de 24',
      factor: 24,
      precio: 20,
      codigo: null,
    },
    ...[1].map(() => ({
      id: 6,
      productoId: 50,
      producto: 'Coca',
      descripcion: 'Unidad',
      factor: 1,
      precio: 1,
      codigo: null,
    })),
  ]);

  it('quita el paquete si la presentación elegida ya es ese paquete', () => {
    const l = linea({
      presentacion_id: 5,
      paquete: { descripcion: 'Caja', unidades: 24 },
    });
    const [r] = quitarPaqueteRedundante([l], cat);
    expect(r.paquete).toBeNull();
    const b = borrador([r]);
    const lotes = convertirLotes(b, cat)!;
    expect(lotes[0].conversion.cantidadBase).toBe(48);
  });

  it('deja el paquete si la presentación es la unidad (factor 1)', () => {
    const l = linea({
      presentacion_id: 6,
      paquete: { descripcion: 'Unidad', unidades: 24 },
    });
    expect(quitarPaqueteRedundante([l], cat)[0].paquete).not.toBeNull();
    const m = linea({
      presentacion_id: 6,
      paquete: { descripcion: 'Caja', unidades: 24 },
    });
    expect(quitarPaqueteRedundante([m], cat)[0].paquete).not.toBeNull();
  });
});

describe('plural en la pregunta', () => {
  it('quita la tilde de galón/jamón', () => {
    expect(preguntaUnidades('Caja', 'Galón', 'Aceite')).toBe(
      '¿Cuántas galones trae cada caja de Aceite?',
    );
    expect(preguntaUnidades('Caja', 'Jamón', 'X')).toContain('jamones');
    expect(preguntaUnidades('Caja', 'Libra', 'X')).toContain('libras');
  });
});

describe('paquete en el resumen', () => {
  it('muestra el paquete y convierte a unidad base', () => {
    const b = borrador([
      linea({ paquete: { descripcion: 'Caja', unidades: 24 } }),
    ]);
    const ev = evaluarBorrador(b, catalogo);
    expect(ev.completo).toBe(true);
    expect(ev.lineas[0]).toBe(
      '1. 2 Caja (24 Unidad c/u) de Coca-Cola por $40.00 → 48 unidades a $0.8333',
    );
    const lotes = convertirLotes(b, catalogo)!;
    expect(lotes[0].conversion.cantidadBase).toBe(48);
    expect(lotes[0].conversion.costoUnitario).toBe(0.8333);
  });

  it('sin cuántas trae: pregunta y no ofrece guardar', () => {
    const b = borrador([
      linea({ paquete: { descripcion: 'Caja', unidades: null } }),
    ]);
    const ev = evaluarBorrador(b, catalogo);
    expect(ev.completo).toBe(false);
    expect(ev.faltantes).toContain(
      '¿Cuántas unidades trae cada caja de Coca-Cola?',
    );
    expect(convertirLotes(b, catalogo)).toBeNull();
    const r = respuestaBorrador(b, catalogo);
    expect((r.botones ?? []).flat().map((x) => x.datos)).not.toContain(
      'guardar',
    );
  });

  it('usa la descripción de la presentación si no es "Unidad"', () => {
    const b = borrador([
      linea({
        presentacion_id: 2,
        texto_original: 'frijol',
        paquete: { descripcion: 'Quintal', unidades: null },
      }),
    ]);
    expect(evaluarBorrador(b, catalogo).faltantes).toContain(
      '¿Cuántas libras trae cada quintal de Frijol?',
    );
    expect(preguntaUnidades('Caja de 24', null, 'X')).toBe(
      '¿Cuántas unidades trae cada caja de 24 de X?',
    );
  });

  it('un borrador viejo sin "paquete" se evalúa igual que antes', () => {
    const vieja = linea({});
    delete (vieja as { paquete?: unknown }).paquete;
    const ev = evaluarBorrador(borrador([vieja]), catalogo);
    expect(ev.completo).toBe(true);
    expect(ev.lineas[0]).toContain('→ 2 unidades a $20.0000');
  });

  it('producto nuevo sin factor: pregunta cuántas trae', () => {
    const b = borrador([]);
    b.productos_nuevos = [
      {
        texto_original: 'galletas',
        nombre: 'Galletas',
        descripcion_presentacion: 'Caja',
        factor: null,
        unidad_venta: null,
        cantidad: 2,
        total_linea: 24,
        precio_venta: 0.5,
      },
    ];
    const ev = evaluarBorrador(b, catalogo);
    expect(ev.completo).toBe(false);
    expect(ev.faltantes).toContain(
      '¿Cuántas unidades trae cada caja de Galletas?',
    );
  });
});

describe('huella del borrador en el botón guardar', () => {
  const completo = () => borrador([linea({})]);

  it('el botón trae guardar:<huella de 10 hex> y cabe en 64 bytes', () => {
    const r = respuestaBorrador(completo(), catalogo);
    const datos = (r.botones ?? []).flat().map((b) => b.datos);
    const guardar = datos.find((d) => d.startsWith('guardar'));
    expect(guardar).toBe(`guardar:${huellaBorrador(completo())}`);
    expect(guardar).toMatch(/^guardar:[0-9a-f]{10}$/);
    expect(Buffer.byteLength(guardar!)).toBeLessThanOrEqual(64);
  });

  it('no depende del orden de las claves (jsonb las reordena)', () => {
    const a = completo();
    const reordenado = JSON.parse(
      JSON.stringify({
        preguntas: a.preguntas,
        lineas: a.lineas.map((l) => ({
          confianza: l.confianza,
          total_linea: l.total_linea,
          texto_original: l.texto_original,
          cantidad: l.cantidad,
          paquete: l.paquete,
          presentacion_id: l.presentacion_id,
          precio_unitario: l.precio_unitario,
        })),
        total_factura: a.total_factura,
        productos_nuevos: a.productos_nuevos,
        origen_pago: a.origen_pago,
        proveedor: a.proveedor,
      }),
    ) as Borrador;
    expect(huellaBorrador(reordenado)).toBe(huellaBorrador(a));
  });

  it('cambia cuando cambia el borrador', () => {
    const a = completo();
    expect(huellaBorrador({ ...a, proveedor: 'Otro' })).not.toBe(
      huellaBorrador(a),
    );
    expect(huellaBorrador(borrador([linea({ cantidad: 3 })]))).not.toBe(
      huellaBorrador(a),
    );
  });
});

describe('resumen de una compra vacía o sin líneas', () => {
  const vacio = (extra: Partial<Borrador> = {}): Borrador => ({
    proveedor: null,
    origen_pago: null,
    lineas: [],
    productos_nuevos: [],
    total_factura: null,
    preguntas: [],
    ...extra,
  });

  it('con compra vacía no muestra el total en cero', () => {
    const r = respuestaBorrador(vacio(), catalogo);
    expect(r.texto).toContain('Todavía no tengo nada de la compra.');
    expect(r.texto).not.toContain('Total $0.00');
    expect(r.texto).toContain('Me falta:');
    expect(r.texto).not.toContain('Me falta saber');
  });

  it('las preguntas que el modelo dejó en el borrador no se imprimen (las hace él en su texto)', () => {
    const r = respuestaBorrador(vacio({ preguntas: ['¿Cuántos?'] }), catalogo);
    expect(r.texto).not.toContain('¿Cuántos?');
    expect(r.texto.split('¿Qué compraste?').length - 1).toBe(1);
  });

  it('con proveedor pero sin líneas no muestra "Total $0.00"', () => {
    const r = respuestaBorrador(vacio({ proveedor: 'La Fuente' }), catalogo);
    expect(r.texto).not.toContain('Total $0.00');
    expect(r.texto).toContain('Proveedor: La Fuente');
  });
});

describe('producto nuevo dentro de una compra', () => {
  const cat = new Catalogo(
    [
      {
        id: 1,
        productoId: 10,
        producto: 'Pepsi',
        descripcion: 'Unidad',
        factor: 1,
        precio: 0.7,
        codigo: '7501',
      },
    ],
    [{ id: 7, nombre: 'Accesorios' }],
  );
  const unidad = {
    descripcion: 'Unidad',
    factor: 1,
    precio_venta: 0.25 as number | null,
    codigo_barras: null as string | null,
  };
  const nuevo = (extra: Record<string, unknown> = {}) => ({
    texto_original: 'colas de cabello',
    nombre: 'Colas de cabello',
    categoria_id: null,
    descripcion_presentacion: 'Unidad',
    factor: 1 as number | null,
    unidad_venta: null,
    cantidad: 20,
    total_linea: 2 as number | null,
    precio_venta: null,
    presentaciones_venta: [unidad],
    ...extra,
  });
  const compra = (
    n: ReturnType<typeof nuevo>,
    extra: Partial<Borrador> = {},
  ) => ({
    ...borrador([]),
    proveedor: 'Los chinos',
    origen_pago: 'CAPITAL' as const,
    productos_nuevos: [n],
    ...extra,
  });

  it('muestra costo por unidad, precio de venta y ganancia por unidad', () => {
    const r = respuestaBorrador(compra(nuevo()), cat);
    expect(r.texto).toContain('20 unidades a $0.1000 (se crea «por revisar»)');
    expect(r.texto).toContain(
      'Se vende: Unidad a $0.25 (ganancia $0.15 por unidad)',
    );
    expect(r.texto).toContain('Total $2.00');
  });

  it('con varias presentaciones calcula la ganancia de cada una', () => {
    const r = respuestaBorrador(
      compra(
        nuevo({
          presentaciones_venta: [
            unidad,
            {
              descripcion: 'Paquete de 3',
              factor: 3,
              precio_venta: 0.65,
              codigo_barras: null,
            },
          ],
        }),
      ),
      cat,
    );
    expect(r.texto).toContain(
      'Se vende: Paquete de 3 a $0.65 (ganancia $0.35 por paquete de 3)',
    );
    expect(r.texto).not.toContain('paquete de 3), dímelo');
  });

  it('con una sola presentación ofrece añadir otra', () => {
    const r = respuestaBorrador(compra(nuevo()), cat);
    expect(r.texto).toContain('paquete de 3');
  });

  it('con categoría dice dónde se crea', () => {
    const r = respuestaBorrador(compra(nuevo({ categoria_id: 7 })), cat);
    expect(r.texto).toContain('se crea en «Accesorios»');
  });

  it('vender por debajo del costo avisa pero no bloquea', () => {
    const r = respuestaBorrador(
      compra(
        nuevo({ presentaciones_venta: [{ ...unidad, precio_venta: 0.05 }] }),
      ),
      cat,
    );
    expect(r.texto).toContain('pierdes $0.05 por unidad');
    expect(r.texto).toContain('por debajo de lo que te costó');
    expect(r.botones?.flat()[0].datos).toMatch(/^guardar:/);
  });

  it('sin precio de venta pregunta y no ofrece guardar', () => {
    const r = respuestaBorrador(
      compra(
        nuevo({ presentaciones_venta: [{ ...unidad, precio_venta: null }] }),
      ),
      cat,
    );
    expect(r.texto).toContain(
      '¿A cuánto vendes cada unidad de Colas de cabello?',
    );
    expect(r.botones?.flat().some((b) => b.datos.startsWith('guardar'))).toBe(
      false,
    );
  });

  it('un borrador viejo (solo precio_venta, sin presentaciones_venta) se evalúa igual', () => {
    const { presentaciones_venta: _omitida, ...viejo } = nuevo({
      precio_venta: 0.25,
    });
    void _omitida;
    const r = respuestaBorrador(compra(viejo as ReturnType<typeof nuevo>), cat);
    expect(r.texto).toContain('Se vende: Unidad a $0.25');
  });

  it('código de barras en producto nuevo se muestra en el resumen', () => {
    const r = respuestaBorrador(
      compra(
        nuevo({
          presentaciones_venta: [{ ...unidad, codigo_barras: '10070001755' }],
        }),
      ),
      cat,
    );
    expect(r.texto).toContain('· código 10070001755');
  });

  it('código repetido en una presentación nueva: conflicto con botón para quitarlo', () => {
    const r = respuestaBorrador(
      compra(
        nuevo({ presentaciones_venta: [{ ...unidad, codigo_barras: '7501' }] }),
      ),
      cat,
    );
    expect(r.texto).toContain('Ese código de barras ya es de «Pepsi»');
    expect(r.botones?.flat().map((b) => b.datos)).toEqual([
      'quitarcodigo',
      'cancelar',
    ]);
  });

  it('nombre igual a un producto activo: solo aviso', () => {
    const r = respuestaBorrador(compra(nuevo({ nombre: 'pepsi' })), cat);
    expect(r.texto).toContain(
      'Ya tienes «Pepsi» a $0.70; si es otro, guárdalo igual.',
    );
    expect(r.botones?.flat()[0].datos).toMatch(/^guardar:/);
  });

  it('el costo por unidad sale de un precio unitario ("a 0.10 cada una")', () => {
    const v = validarObjetoModelo(
      {
        productos_nuevos: [
          {
            nombre: 'Colas',
            cantidad: 20,
            precio_unitario: 0.1,
            presentaciones_venta: [unidad],
          },
        ],
      },
      cat,
    );
    expect(v.ok && v.borrador.productos_nuevos[0].total_linea).toBe(2);
  });
});
