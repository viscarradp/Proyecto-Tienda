import { Borrador } from './borrador';
import { Catalogo } from './catalogo';
import {
  aJson,
  conTurnos,
  deJson,
  MAX_TURNOS,
  memoriaVacia,
  Propuesta,
  propuestaVacia,
  quitarCodigosEnConflicto,
} from './conversacion';

const compraVacia: Borrador = {
  proveedor: null,
  origen_pago: null,
  lineas: [],
  productos_nuevos: [],
  total_factura: null,
  preguntas: [],
};

describe('memoria v2 en el jsonb', () => {
  it('guarda y lee turnos y propuesta', () => {
    const propuesta: Propuesta = {
      tipo: 'compra',
      borrador: { ...compraVacia, proveedor: 'La Fuente' },
    };
    const m = conTurnos(memoriaVacia(), 'hola', 'buenas', propuesta);
    const json = aJson(m) as { v: number };
    expect(json.v).toBe(2);
    expect(deJson(json)).toEqual(m);
  });

  it('una propuesta vacía se guarda como null', () => {
    const m = {
      turnos: [],
      propuesta: { tipo: 'compra' as const, borrador: compraVacia },
    };
    expect((aJson(m) as { propuesta: unknown }).propuesta).toBeNull();
    expect(propuestaVacia(m.propuesta)).toBe(true);
    expect(propuestaVacia(null)).toBe(true);
  });

  it('deja los últimos 12 turnos y recorta los textos largos', () => {
    let m = memoriaVacia();
    for (let i = 0; i < 10; i++) m = conTurnos(m, `d${i}`, `b${i}`, null);
    expect(m.turnos).toHaveLength(MAX_TURNOS);
    expect(m.turnos[0].texto).toBe('d4');
    const largo = conTurnos(memoriaVacia(), 'x'.repeat(1000), 'ok', null);
    expect(largo.turnos[0].texto.length).toBeLessThanOrEqual(600);
  });

  it('descarta turnos con forma rara al leer', () => {
    const m = deJson({
      v: 2,
      turnos: [{ rol: 'otro', texto: 'x' }, { rol: 'bot', texto: 'ok' }, 5],
      propuesta: null,
    });
    expect(m?.turnos).toEqual([{ rol: 'bot', texto: 'ok' }]);
  });
});

describe('filas viejas (sin v: 2)', () => {
  it('con el borrador vacío es una conversación nueva (null)', () => {
    expect(
      deJson({ ...compraVacia, preguntas: ['¿Qué compraste?'] }),
    ).toBeNull();
    expect(deJson({ ...compraVacia, tipo: 'compra' })).toBeNull();
    expect(deJson(null)).toBeNull();
  });

  it('con datos se conserva como propuesta de compra', () => {
    const m = deJson({ ...compraVacia, proveedor: 'La Fuente' });
    expect(m?.turnos).toEqual([]);
    expect(m?.propuesta?.tipo).toBe('compra');
    expect((m?.propuesta?.borrador as Borrador).proveedor).toBe('La Fuente');
  });

  it('una fila de producto de la forma anterior se descarta', () => {
    expect(
      deJson({ tipo: 'producto', nombre: 'Fanta', precio_venta: 1 }),
    ).toBeNull();
  });
});

describe('quitarCodigosEnConflicto', () => {
  const cat = new Catalogo([
    {
      id: 1,
      productoId: 10,
      producto: 'Pepsi',
      descripcion: 'Unidad',
      factor: 1,
      precio: 0.7,
      codigo: '7501',
    },
  ]);
  const pres = (descripcion: string, codigo: string | null) => ({
    descripcion,
    factor: 1,
    precio_venta: 1,
    codigo_barras: codigo,
  });

  it('en un producto quita solo los códigos que chocan o se repiten', () => {
    const p = quitarCodigosEnConflicto(
      {
        tipo: 'producto',
        borrador: {
          nombre: 'X',
          categoria_id: null,
          presentaciones: [
            pres('A', '7501'),
            pres('B', '999'),
            pres('C', '999'),
          ],
        },
      },
      cat,
    );
    expect(
      p.tipo === 'producto' &&
        p.borrador.presentaciones.map((x) => x.codigo_barras),
    ).toEqual([null, '999', null]);
  });
});
