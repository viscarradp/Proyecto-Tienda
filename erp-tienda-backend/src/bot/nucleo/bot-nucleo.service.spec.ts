/* eslint-disable @typescript-eslint/no-unsafe-member-access -- dobles de prueba con datos JSON sin tipo */
import { ConflictException } from '@nestjs/common';
import { ErrorLlm } from './llm/cliente-llm';
import type { MensajeLlm } from './llm/cliente-llm';
import type { RespuestaBot } from './contrato';
import { NOMBRES_HERRAMIENTAS } from './herramientas';
import { dice, filaProducto, llama, montar, Montaje } from './falsos.spec';

const datos = (r: RespuestaBot) => (r.botones ?? []).flat().map((b) => b.datos);
const titulos = (r: RespuestaBot) =>
  (r.botones ?? []).flat().map((b) => b.texto);
const guardar = (r: RespuestaBot, prefijo = 'guardar:') => {
  const d = datos(r).find((x) => x.startsWith(prefijo));
  if (!d) throw new Error(`la respuesta no trae el botón ${prefijo}`);
  return d;
};

/** Todo botón cabe en WhatsApp: título ≤ 20, `datos` ≤ 64 bytes, ≤ 3 por respuesta. */
function cabeEnWhatsApp(r: RespuestaBot) {
  const planos = (r.botones ?? []).flat();
  expect(planos.length).toBeLessThanOrEqual(3);
  for (const b of planos) {
    expect(b.texto.length).toBeLessThanOrEqual(20);
    expect(Buffer.byteLength(b.datos)).toBeLessThanOrEqual(64);
  }
}

/** Resultados de herramientas que recibió el modelo en su llamada n. */
const resultadosTool = (m: Montaje, llamada: number) =>
  m.llamadas[llamada]
    .filter(
      (x): x is Extract<MensajeLlm, { role: 'tool' }> => x.role === 'tool',
    )
    .map((x) => JSON.parse(x.content) as Record<string, any>);

const unidad = { descripcion: 'Unidad', factor: 1, precio_venta: 0.25 };
const paquete3 = { descripcion: 'Paquete de 3', factor: 3, precio_venta: 0.65 };
const colas = (extra: Record<string, unknown> = {}) => ({
  nombre: 'Colas de cabello',
  descripcion_presentacion: 'Unidad',
  factor: 1,
  cantidad: 20,
  precio_unitario: 0.1,
  presentaciones_venta: [unidad],
  ...extra,
});
const compraColas = (extra: Record<string, unknown> = {}) => ({
  proveedor: 'Los chinos',
  lineas: [],
  productos_nuevos: [colas()],
  ...extra,
});
const cocaNueva = (extra: Record<string, unknown> = {}) => ({
  nombre: 'Coca-Cola 600 ml',
  categoria_id: 7,
  presentaciones: [
    {
      descripcion: 'Unidad',
      factor: 1,
      precio_venta: 0.75,
      codigo_barras: '7501055300075',
    },
  ],
  ...extra,
});

const filaVieja = (borrador: Record<string, unknown>) => ({
  chat_id: 'chat-1',
  usuario_id: 1,
  estado: 'BORRADOR',
  actualizado_en: new Date(),
  borrador,
});
const compraViejaVacia = {
  proveedor: null,
  origen_pago: null,
  lineas: [],
  productos_nuevos: [],
  total_factura: null,
  preguntas: ['¿Qué compraste?', '¿Cuántos?'],
};

describe('el caso que falló en WhatsApp: fila vieja de compra vacía', () => {
  it('"Quiero agregar un nuevo producto" no da la ayuda de compras ni preguntas duplicadas', async () => {
    const m = montar();
    m.prisma.filas.set('chat-1', filaVieja(compraViejaVacia));
    m.cola.push(
      dice('¡Claro! ¿Cómo se llama el producto y a cuánto lo vendes?'),
    );
    const r = await m.msg('Quiero agregar un nuevo producto');
    expect(r.texto).toBe(
      '¡Claro! ¿Cómo se llama el producto y a cuánto lo vendes?',
    );
    expect(r.texto).not.toContain('¿Qué compraste?');
    expect(r.texto).not.toContain('Total $0.00');
    // La fila vieja y vacía no quedó como "modo compra": el modelo vio "(ninguna)".
    const ultimo = m.llamadas[0].at(-1) as { content: { text: string }[] };
    expect(ultimo.content[0].text).toContain('PROPUESTA ACTUAL:\n(ninguna)');
    expect(m.prisma.memoria().v).toBe(2);
    expect(m.prisma.memoria().propuesta).toBeNull();
  });

  it('una fila vieja con datos de compra se conserva como propuesta de compra', async () => {
    const m = montar();
    m.prisma.filas.set(
      'chat-1',
      filaVieja({ ...compraViejaVacia, proveedor: 'La Fuente', preguntas: [] }),
    );
    const r = await m.msg('menú');
    expect(titulos(r)[0]).toBe('Seguir con la compra');
    expect(m.llamadas).toHaveLength(0);
  });

  it('una fila vieja de más de 24 horas se descarta', async () => {
    const m = montar();
    m.prisma.filas.set('chat-1', {
      ...filaVieja({ ...compraViejaVacia, proveedor: 'X' }),
      actualizado_en: new Date(Date.now() - 25 * 3600_000),
    });
    const r = await m.msg('menú');
    expect(titulos(r)).toEqual([
      'Registrar compra',
      'Agregar producto',
      'Ayuda',
    ]);
  });
});

describe('sin IA: menú y cancelar', () => {
  it.each(['menú', 'Menu', '/start', '/menu', '/start@MiBot', 'inicio', ''])(
    '«%s» da el menú al instante',
    async (texto) => {
      const m = montar();
      const r = await m.msg(texto);
      expect(r.texto).toContain('¿Qué quieres hacer hoy?');
      expect(datos(r)).toEqual(['menu:compra', 'menu:producto', 'menu:ayuda']);
      expect(m.llamadas).toHaveLength(0);
      cabeEnWhatsApp(r);
    },
  );

  it('/cancelar y "cancelar" descartan lo que esté en curso, sin IA', async () => {
    const m = montar();
    m.cola.push(llama('proponer_producto', cocaNueva()), dice('Listo'));
    await m.msg('agrega coca');
    expect(m.prisma.filas.size).toBe(1);
    const n = m.llamadas.length;
    await m.msg('/cancelar');
    expect(m.prisma.filas.size).toBe(0);
    m.cola.push(llama('proponer_producto', cocaNueva()), dice('Listo'));
    await m.msg('agrega coca otra vez');
    await m.msg('cancelar');
    expect(m.prisma.filas.size).toBe(0);
    expect(m.llamadas.length).toBe(n + 2);
  });

  it('el menú con algo en curso ofrece seguir', async () => {
    const m = montar();
    m.cola.push(llama('proponer_producto', cocaNueva()), dice('Listo'));
    await m.msg('agrega coca');
    const r = await m.msg('menú');
    expect(titulos(r)[0]).toBe('Seguir con producto');
    const seguir = await m.accion('menu:seguir');
    expect(seguir.texto).toContain('Coca-Cola 600 ml');
  });

  it('solo la dueña: otro usuario no usa el bot ni la IA', async () => {
    const m = montar();
    m.prisma.rol = 'CAJERO';
    const r = await m.msg('agrega Fanta a 0.50');
    expect(r.texto).toContain('Esto lo hace la dueña');
    expect(m.llamadas).toHaveLength(0);
  });
});

describe('con el agente: saludo, menú y consultas', () => {
  it('"Hola" lo atiende el agente, que saluda y adjunta el menú con mostrar_menu', async () => {
    const m = montar();
    m.cola.push(llama('mostrar_menu'), dice('¡Hola! ¿Qué hacemos hoy?'));
    const r = await m.msg('Hola');
    expect(r.texto).toBe('¡Hola! ¿Qué hacemos hoy?');
    expect(datos(r)).toEqual(['menu:compra', 'menu:producto', 'menu:ayuda']);
    expect(m.llamadas).toHaveLength(2);
    cabeEnWhatsApp(r);
  });

  it('un botón del menú le pasa al agente una intención en texto', async () => {
    const m = montar();
    m.cola.push(dice('¡Va! ¿Cómo se llama el producto?'));
    const r = await m.accion('menu:producto');
    expect(r.texto).toBe('¡Va! ¿Cómo se llama el producto?');
    const ultimo = m.llamadas[0].at(-1) as { content: { text: string }[] };
    expect(ultimo.content[0].text).toContain(
      'Quiero agregar un nuevo producto.',
    );

    m.cola.push(dice('Claro'));
    await m.accion('menu:compra');
    const u2 = m.llamadas[1].at(-1) as { content: { text: string }[] };
    expect(u2.content[0].text).toContain('Quiero registrar una compra.');
    m.cola.push(dice('Te explico'));
    await m.accion('menu:ayuda');
    const u3 = m.llamadas[2].at(-1) as { content: { text: string }[] };
    expect(u3.content[0].text).toContain('Necesito ayuda');
  });

  it('consulta de existencias: responde con buscar_productos, sin botones ni propuesta', async () => {
    const m = montar();
    m.prisma.productosFila = [
      filaProducto(5, 'Coca-Cola 600 ml', [
        { id: 50, descripcion: 'Unidad', factor: 1, precio: 0.7 },
      ]),
    ];
    m.prisma.stock.set(5, 12);
    m.cola.push(
      llama('buscar_productos', { texto: 'coca' }),
      dice('Te quedan 12 Coca-Cola 600 ml.'),
    );
    const r = await m.msg('¿cuántas cocas me quedan?');
    expect(r.texto).toBe('Te quedan 12 Coca-Cola 600 ml.');
    expect(r.botones).toBeUndefined();
    const [res] = resultadosTool(m, 1);
    expect(res.resultados[0]).toMatchObject({
      id: 5,
      existencias: 12,
      presentaciones: [{ id: 50, precio_venta: 0.7 }],
    });
    expect(m.prisma.memoria().propuesta).toBeNull();
  });

  it('producto existente: el modelo ve el duplicado y pregunta; no se propone nada', async () => {
    const m = montar();
    m.prisma.productosFila = [
      filaProducto(5, 'Coca-Cola 600 ml', [
        { id: 50, descripcion: 'Unidad', factor: 1, precio: 0.7 },
      ]),
    ];
    m.cola.push(
      llama('buscar_productos', { texto: 'coca 600' }),
      dice('Ya tienes «Coca-Cola 600 ml» a $0.70. ¿Es otro producto?'),
    );
    const r = await m.msg('Agrega Coca 600 a 0.75');
    expect(r.texto).toContain('Ya tienes «Coca-Cola 600 ml» a $0.70');
    expect(r.botones).toBeUndefined();
    expect(m.prisma.memoria().propuesta).toBeNull();
    expect(m.productos.create).not.toHaveBeenCalled();
  });

  it('si propone un duplicado igual, el código avisa (resultado y resumen) y no bloquea', async () => {
    const m = montar();
    m.prisma.categoriasFila = [{ id: 7, nombre: 'Bebidas' }];
    m.prisma.productosFila = [
      filaProducto(5, 'Coca-Cola 600 ml', [
        { id: 50, descripcion: 'Unidad', factor: 1, precio: 0.7 },
      ]),
    ];
    m.cola.push(
      llama('proponer_producto', cocaNueva({ presentaciones: [unidad] })),
      dice('Ojo, ya existe uno parecido. ¿Es otro?'),
    );
    const r = await m.msg('sí, es otro: Coca-Cola 600 ml a 0.25');
    expect(resultadosTool(m, 1)[0].avisos[0]).toContain(
      'Ya tienes «Coca-Cola 600 ml» a $0.70',
    );
    expect(r.texto).toContain('Ya tienes «Coca-Cola 600 ml» a $0.70');
    expect(guardar(r, 'guardarp:')).toMatch(/^guardarp:/);
  });

  it('estado_caja y buscar_proveedores devuelven datos compactos', async () => {
    const m = montar();
    m.prisma.turnoAbierto = { efectivo_esperado: '55.50' };
    m.prisma.saldoBoveda = '120';
    m.prisma.proveedoresFila = [
      { proveedor: 'La Fuente', compras: 3, fecha: new Date('2026-11-20') },
    ];
    m.cola.push(
      llama('estado_caja'),
      llama('buscar_proveedores', { texto: 'fuente' }),
      dice('Hay caja abierta.'),
    );
    await m.msg('¿hay caja abierta?');
    expect(resultadosTool(m, 1)[0]).toEqual({
      turno_abierto: true,
      gaveta: 55.5,
      boveda: 120,
    });
    expect(resultadosTool(m, 2).at(-1)!.proveedores[0]).toEqual({
      nombre: 'La Fuente',
      compras: 3,
      ultima_compra: '2026-11-20',
    });
  });
});

describe('proponer y guardar un producto', () => {
  const conCategoria = () => {
    const m = montar();
    m.prisma.categoriasFila = [{ id: 7, nombre: 'Bebidas' }];
    m.productos.create.mockResolvedValue({
      id: 50,
      nombre: 'Coca-Cola 600 ml',
      presentaciones: [{ id: 90, factor_conversion: 1 }],
    });
    m.productos.createRapido.mockResolvedValue({
      id: 51,
      nombre: 'Fanta',
      presentaciones: [{ id: 91, factor_conversion: 1 }],
    });
    return m;
  };

  it('el mensaje final es el texto del modelo + el resumen del código; solo el botón guarda', async () => {
    const m = conCategoria();
    m.cola.push(
      llama('proponer_producto', cocaNueva()),
      dice('Te lo dejo listo para confirmar.'),
    );
    const r = await m.msg('Agrega Coca-Cola 600 ml, la vendo a 0.75');
    expect(r.texto.startsWith('Te lo dejo listo para confirmar.')).toBe(true);
    expect(r.texto).toContain('Nombre: Coca-Cola 600 ml');
    expect(r.texto).toContain('Categoría: Bebidas');
    expect(r.texto).toContain('Se vende: Unidad a $0.75');
    expect(titulos(r)).toEqual(['Sí, guardar', 'Cancelar']);
    cabeEnWhatsApp(r);
    // Proponer no escribe nada.
    expect(m.productos.create).not.toHaveBeenCalled();
    expect(m.productos.createRapido).not.toHaveBeenCalled();

    const listo = await m.accion(guardar(r, 'guardarp:'));
    expect(m.productos.create).toHaveBeenCalledWith({
      nombre: 'Coca-Cola 600 ml',
      categoria_id: 7,
      presentaciones: [
        {
          descripcion: 'Unidad',
          factor_conversion: 1,
          precio_venta: 0.75,
          codigo_barras: '7501055300075',
        },
      ],
    });
    expect(listo.texto).toContain('Listo, agregué «Coca-Cola 600 ml» a $0.75.');
    expect(listo.texto).toContain('no tiene existencias');
    expect(datos(listo)).toEqual(['deshacerp:50', 'menu:compra']);
    expect(m.prisma.filas.size).toBe(0);
    cabeEnWhatsApp(listo);
  });

  it('sin categoría y con una presentación usa createRapido ("Por revisar")', async () => {
    const m = conCategoria();
    m.cola.push(
      llama(
        'proponer_producto',
        cocaNueva({
          nombre: 'Fanta',
          categoria_id: null,
          presentaciones: [unidad],
        }),
      ),
      dice('Listo'),
    );
    const r = await m.msg('agrega Fanta a 0.25');
    expect(r.texto).toContain('Por revisar');
    await m.accion(guardar(r, 'guardarp:'));
    expect(m.productos.createRapido).toHaveBeenCalledWith({
      nombre: 'Fanta',
      precio_venta: 0.25,
      descripcion: 'Unidad',
      codigo_barras: null,
    });
  });

  it('sin categoría y con varias presentaciones usa createPorRevisar', async () => {
    const m = conCategoria();
    m.productos.createPorRevisar.mockResolvedValue({
      id: 52,
      nombre: 'Galletas',
      presentaciones: [],
    });
    m.cola.push(
      llama(
        'proponer_producto',
        cocaNueva({
          nombre: 'Galletas',
          categoria_id: null,
          presentaciones: [unidad, paquete3],
        }),
      ),
      dice('Listo'),
    );
    const r = await m.msg('agrega galletas');
    const listo = await m.accion(guardar(r, 'guardarp:'));
    expect(m.productos.createPorRevisar).toHaveBeenCalledWith('Galletas', [
      {
        descripcion: 'Unidad',
        factor_conversion: 1,
        precio_venta: 0.25,
        codigo_barras: null,
      },
      {
        descripcion: 'Paquete de 3',
        factor_conversion: 3,
        precio_venta: 0.65,
        codigo_barras: null,
      },
    ]);
    expect(listo.texto).toContain('con 2 presentaciones');
  });

  it('propuesta incompleta: "Me falta:" y sin botón de guardar', async () => {
    const m = conCategoria();
    m.cola.push(
      llama(
        'proponer_producto',
        cocaNueva({
          presentaciones: [
            { descripcion: 'Unidad', factor: 1, precio_venta: null },
          ],
        }),
      ),
      dice('¿A cuánto lo vendes?'),
    );
    const r = await m.msg('agrega coca');
    expect(resultadosTool(m, 1)[0]).toMatchObject({
      ok: true,
      completo: false,
      faltantes: ['¿A qué precio lo vendes?'],
    });
    expect(r.texto).toContain('Me falta:');
    expect(datos(r)).toEqual(['cancelar']);
  });

  it('argumentos inválidos: el modelo recibe el error y no queda propuesta', async () => {
    const m = conCategoria();
    m.cola.push(
      llama('proponer_producto', { nombre: 5, presentaciones: [] }),
      dice('Perdón, ¿cómo se llama?'),
    );
    const r = await m.msg('agrega algo');
    expect(resultadosTool(m, 1)[0].ok).toBe(false);
    expect(r.botones).toBeUndefined();
    expect(m.prisma.memoria().propuesta).toBeNull();
  });

  it('código repetido: conflicto real, ofrece quitarlo y no deja guardar', async () => {
    const m = conCategoria();
    m.prisma.productosFila = [
      filaProducto(1, 'Pepsi 600 ml', [
        {
          id: 10,
          descripcion: 'Unidad',
          factor: 1,
          precio: 0.7,
          codigo: '7501055300075',
        },
      ]),
    ];
    m.cola.push(
      llama('proponer_producto', cocaNueva()),
      dice('Ese código ya lo tiene otro producto.'),
    );
    const r = await m.msg('agrega coca con código 7501055300075');
    expect(r.texto).toContain('Ese código de barras ya es de «Pepsi 600 ml»');
    expect(resultadosTool(m, 1)[0].conflictos[0]).toContain('Pepsi 600 ml');
    expect(datos(r)).toEqual(['quitarcodigo', 'cancelar']);
    const sin = await m.accion('quitarcodigo');
    expect(sin.texto).not.toContain('código 7501055300075');
    expect(guardar(sin, 'guardarp:')).toMatch(/^guardarp:/);
  });

  it('un botón guardar de un resumen viejo no guarda (huella)', async () => {
    const m = conCategoria();
    m.cola.push(llama('proponer_producto', cocaNueva()), dice('ok'));
    const r1 = await m.msg('agrega coca');
    const viejo = guardar(r1, 'guardarp:');
    m.cola.push(
      llama(
        'proponer_producto',
        cocaNueva({ presentaciones: [{ ...unidad, precio_venta: 0.8 }] }),
      ),
      dice('ok'),
    );
    await m.msg('mejor a 0.80');
    const r = await m.accion(viejo);
    expect(r.texto).toContain('cambió después de ese mensaje');
    expect(m.productos.create).not.toHaveBeenCalled();
    expect(m.prisma.filas.size).toBe(1);
  });

  it('un segundo toque mientras guarda no crea dos productos', async () => {
    const m = conCategoria();
    m.cola.push(llama('proponer_producto', cocaNueva()), dice('ok'));
    const r = await m.msg('agrega coca');
    const d = guardar(r, 'guardarp:');
    const [a, b] = await Promise.all([m.accion(d), m.accion(d)]);
    expect(m.productos.create).toHaveBeenCalledTimes(1);
    expect([a.texto, b.texto].some((t) => t.includes('Listo, agregué'))).toBe(
      true,
    );
  });

  it('carrera: el servicio rechaza el código al guardar y la propuesta sigue', async () => {
    const m = conCategoria();
    m.productos.create.mockRejectedValue(
      new ConflictException('Ese código de barras ya es de «Pepsi»'),
    );
    m.cola.push(llama('proponer_producto', cocaNueva()), dice('ok'));
    const r = await m.msg('agrega coca');
    const g = await m.accion(guardar(r, 'guardarp:'));
    expect(g.texto).toContain('Ese código de barras ya es de «Pepsi»');
    expect(datos(g)).toEqual(['quitarcodigo', 'cancelar']);
    expect(m.prisma.filas.get('chat-1')?.estado).toBe('BORRADOR');
  });

  it('una propuesta a la vez: otra cosa con algo a medias da conflicto', async () => {
    const m = conCategoria();
    m.cola.push(llama('proponer_producto', cocaNueva()), dice('ok'));
    await m.msg('agrega coca');
    m.cola.push(
      llama('proponer_compra', compraColas()),
      dice('Primero terminemos el producto.'),
    );
    const r = await m.msg('y también una compra');
    expect(resultadosTool(m, 3)[0]).toMatchObject({ ok: false });
    expect(resultadosTool(m, 3)[0].conflictos[0]).toContain(
      'un producto a medias',
    );
    expect(r.texto).toBe('Primero terminemos el producto.');
    expect(m.prisma.memoria().propuesta.tipo).toBe('producto');
  });

  it('deshacer dentro de 10 minutos usa ProductosService.remove', async () => {
    const m = conCategoria();
    m.prisma.productosFila = [filaProducto(50, 'Coca', [])];
    m.productos.remove.mockResolvedValue({
      id: 50,
      nombre: 'Coca',
      desactivado: false,
    });
    const r = await m.accion('deshacerp:50');
    expect(m.productos.remove).toHaveBeenCalledWith(50);
    expect(r.texto).toContain('deshice «Coca»');
  });

  it('deshacer avisa si quedó desactivado y no actúa pasados 10 minutos', async () => {
    const m = conCategoria();
    m.prisma.productosFila = [filaProducto(50, 'Coca', [])];
    m.productos.remove.mockResolvedValue({
      id: 50,
      nombre: 'Coca',
      desactivado: true,
    });
    expect((await m.accion('deshacerp:50')).texto).toContain('desactivado');

    m.prisma.productosFila = [
      filaProducto(51, 'Vieja', [], {
        created_at: new Date(Date.now() - 20 * 60_000),
      }),
    ];
    m.productos.remove.mockClear();
    const tarde = await m.accion('deshacerp:51');
    expect(tarde.texto).toContain('Ya pasaron más de 10 minutos');
    expect(m.productos.remove).not.toHaveBeenCalled();
  });
});

describe('compra por impulso', () => {
  const MENSAJE =
    'Estaba en los chinos y compré 20 colas de cabello a 0.10 cada una, las quiero vender a 0.25';

  const montarImpulso = () => {
    const m = montar();
    m.prisma.categoriasFila = [{ id: 7, nombre: 'Accesorios' }];
    m.productos.createPorRevisar.mockImplementation(() => {
      const creado = filaProducto(
        60,
        'Colas de cabello',
        [
          { id: 601, descripcion: 'Unidad', factor: 1, precio: 0.25 },
          { id: 602, descripcion: 'Paquete de 3', factor: 3, precio: 0.65 },
        ],
        { por_revisar: true },
      );
      m.prisma.productosFila.push(creado);
      return Promise.resolve(creado);
    });
    m.productos.createRapido.mockImplementation(() => {
      const creado = filaProducto(
        61,
        'Colas de cabello',
        [{ id: 611, descripcion: 'Unidad', factor: 1, precio: 0.25 }],
        { por_revisar: true },
      );
      m.prisma.productosFila.push(creado);
      return Promise.resolve(creado);
    });
    m.compras.create.mockResolvedValue({ id: 77, monto_total: '2.00' });
    return m;
  };

  it('busca, propone la compra con producto nuevo y el código muestra costo, precio y ganancia', async () => {
    const m = montarImpulso();
    m.cola.push(
      llama('buscar_productos', { texto: 'colas de cabello' }),
      llama('proponer_compra', compraColas()),
      dice('Te lo dejo preparado. ¿De dónde salió el dinero?'),
    );
    const r = await m.msg(MENSAJE);
    expect(resultadosTool(m, 1)[0]).toMatchObject({ total: 0 });
    expect(resultadosTool(m, 2).at(-1)).toMatchObject({
      ok: true,
      completo: false,
      faltantes: [
        '¿De dónde salió el dinero? (Gaveta, Bóveda, quedó fiado o capital de la dueña)',
      ],
    });
    expect(r.texto).toContain('Te lo dejo preparado.');
    expect(r.texto).toContain('20 unidades a $0.1000');
    expect(r.texto).toContain(
      'Se vende: Unidad a $0.25 (ganancia $0.15 por unidad)',
    );
    expect(r.texto).toContain(
      'Total $2.00 · Proveedor: Los chinos · Pago: (falta)',
    );
    expect(r.texto).toContain('Me falta:');
    expect(r.texto).toContain('otra presentación (por ejemplo, paquete de 3)');
    expect(datos(r)).toEqual(
      expect.arrayContaining(['pago:GAVETA', 'pago:BOVEDA']),
    );
    expect(datos(r).some((d) => d.startsWith('guardar'))).toBe(false);
    expect(m.compras.create).not.toHaveBeenCalled();
    expect(m.productos.createPorRevisar).not.toHaveBeenCalled();
  });

  it('flujo completo: de su bolsa, segunda presentación, huella y guardar crea producto, presentaciones y lote', async () => {
    const m = montarImpulso();
    m.cola.push(
      llama('proponer_compra', compraColas()),
      dice('¿De dónde salió el dinero?'),
    );
    await m.msg(MENSAJE);

    m.cola.push(
      llama('proponer_compra', compraColas({ origen_pago: 'CAPITAL' })),
      dice('Revisa el resumen y confirma con el botón.'),
    );
    const r2 = await m.msg('de mi bolsa');
    expect(r2.texto).toContain('Pago: capital de la dueña');
    expect(r2.texto).not.toContain('Me falta:');
    const huella2 = guardar(r2);

    m.cola.push(
      llama(
        'proponer_compra',
        compraColas({
          origen_pago: 'CAPITAL',
          productos_nuevos: [
            colas({ presentaciones_venta: [unidad, paquete3] }),
          ],
        }),
      ),
      dice('Agregué el paquete de 3 a la propuesta.'),
    );
    const r3 = await m.msg('sí, también paquete de 3 a 0.65');
    expect(r3.texto).toContain(
      'Se vende: Paquete de 3 a $0.65 (ganancia $0.35 por paquete de 3)',
    );
    const huella3 = guardar(r3);
    expect(huella3).not.toBe(huella2);

    // El botón del resumen anterior ya no guarda.
    const viejo = await m.accion(huella2);
    expect(viejo.texto).toContain('cambió después de ese mensaje');
    expect(m.compras.create).not.toHaveBeenCalled();

    const listo = await m.accion(huella3);
    expect(m.productos.createPorRevisar).toHaveBeenCalledWith(
      'Colas de cabello',
      [
        {
          descripcion: 'Unidad',
          factor_conversion: 1,
          precio_venta: 0.25,
          codigo_barras: null,
        },
        {
          descripcion: 'Paquete de 3',
          factor_conversion: 3,
          precio_venta: 0.65,
          codigo_barras: null,
        },
      ],
    );
    expect(m.compras.create).toHaveBeenCalledWith(
      {
        proveedor: 'Los chinos',
        estado_pago: 'PAGADO',
        origen_fondos: 'CAPITAL_DUEÑOS',
        detalles_lotes: [
          {
            producto_id: 60,
            costo_unitario_adquisicion: 0.1,
            cantidad_inicial: 20,
          },
        ],
      },
      1,
    );
    expect(listo.texto).toContain('Listo: compra #77 por $2.00.');
    expect(listo.texto).toContain(
      'Productos nuevos creados: Colas de cabello.',
    );
    expect(datos(listo)).toEqual(['deshacer:77', 'menu:inicio']);
    expect(m.prisma.filas.size).toBe(0);
    cabeEnWhatsApp(listo);
  });

  it('con una sola presentación y sin categoría se crea con createRapido ("Por revisar")', async () => {
    const m = montarImpulso();
    m.cola.push(
      llama('proponer_compra', compraColas({ origen_pago: 'CAPITAL' })),
      dice('Revisa y confirma.'),
    );
    const r = await m.msg(MENSAJE);
    await m.accion(guardar(r));
    expect(m.productos.createRapido).toHaveBeenCalledWith({
      nombre: 'Colas de cabello',
      precio_venta: 0.25,
      descripcion: 'Unidad',
      codigo_barras: null,
    });
    expect(m.productos.createPorRevisar).not.toHaveBeenCalled();
  });

  it('con categoría usa ProductosService.create con todas las presentaciones', async () => {
    const m = montarImpulso();
    m.productos.create.mockImplementation(() =>
      Promise.resolve(
        filaProducto(62, 'Colas de cabello', [
          { id: 621, descripcion: 'Unidad', factor: 1, precio: 0.25 },
          { id: 622, descripcion: 'Paquete de 3', factor: 3, precio: 0.65 },
        ]),
      ).then((c) => {
        m.prisma.productosFila.push(c);
        return c;
      }),
    );
    m.cola.push(
      llama(
        'proponer_compra',
        compraColas({
          origen_pago: 'CAPITAL',
          productos_nuevos: [
            colas({
              categoria_id: 7,
              presentaciones_venta: [unidad, paquete3],
            }),
          ],
        }),
      ),
      dice('Listo para confirmar.'),
    );
    const r = await m.msg(MENSAJE);
    expect(r.texto).toContain('se crea en «Accesorios»');
    await m.accion(guardar(r));
    expect(m.productos.create).toHaveBeenCalledWith(
      expect.objectContaining({ nombre: 'Colas de cabello', categoria_id: 7 }),
    );
    expect(
      (m.productos.create.mock.calls[0][0] as { presentaciones: unknown[] })
        .presentaciones,
    ).toHaveLength(2);
    expect(m.compras.create).toHaveBeenCalledTimes(1);
  });

  it('compra de un producto que ya existe: usa su presentación y guarda con la forma de pago elegida', async () => {
    const m = montar();
    m.prisma.productosFila = [
      filaProducto(2, 'Frijol rojo', [
        { id: 20, descripcion: 'Libra', factor: 1, precio: 1 },
      ]),
    ];
    m.compras.create.mockResolvedValue({ id: 5, monto_total: '8.00' });
    m.cola.push(
      llama('proponer_compra', {
        proveedor: 'La Fuente',
        origen_pago: 'BOVEDA',
        lineas: [
          {
            texto_original: 'frijol',
            presentacion_id: 20,
            cantidad: 10,
            total_linea: 8,
            confianza: 'alta',
          },
        ],
      }),
      dice('Te lo dejo listo.'),
    );
    const r = await m.msg(
      'compré 10 libras de frijol en 8 dólares a La Fuente, de la bóveda',
    );
    expect(r.texto).toContain('10 unidades a $0.8000');
    const listo = await m.accion(guardar(r));
    expect(m.compras.create).toHaveBeenCalledWith(
      expect.objectContaining({
        origen_fondos: 'CAJA_GENERAL',
        estado_pago: 'PAGADO',
      }),
      1,
    );
    expect(listo.texto).toContain('Listo: compra #5 por $8.00.');
  });

  it('el botón de pago completa la propuesta sin llamar a la IA', async () => {
    const m = montarImpulso();
    m.cola.push(
      llama('proponer_compra', compraColas()),
      dice('¿De dónde salió?'),
    );
    await m.msg(MENSAJE);
    const n = m.llamadas.length;
    const r = await m.accion('pago:GAVETA');
    expect(r.texto).toContain('Pago: gaveta');
    expect(guardar(r)).toMatch(/^guardar:/);
    expect(m.llamadas.length).toBe(n);
  });
});

describe('el agente: límites, fallas y memoria', () => {
  it('ninguna herramienta escribe: el modelo solo ve consultas y propuestas', () => {
    expect(NOMBRES_HERRAMIENTAS).toEqual([
      'buscar_productos',
      'listar_categorias',
      'buscar_proveedores',
      'estado_caja',
      'proponer_producto',
      'proponer_compra',
      'resumen_negocio',
      'ver_deudas',
      'listar_categorias_gasto',
      'proponer_categoria',
      'proponer_edicion_producto',
      'proponer_gasto',
      'proponer_abono',
      'proponer_ajuste',
      'mostrar_menu',
    ]);
    for (const n of NOMBRES_HERRAMIENTAS) {
      expect(n).not.toMatch(/guardar|crear|registrar|eliminar|anular|borrar/);
    }
  });

  it('se pasa de 6 llamadas al modelo: MSG_NO_PUDE y el estado queda igual', async () => {
    const m = montar();
    m.prisma.categoriasFila = [{ id: 7, nombre: 'Bebidas' }];
    m.cola.push(llama('proponer_producto', cocaNueva()), dice('ok'));
    await m.msg('agrega coca');
    const antes = JSON.stringify(m.prisma.memoria());
    const n = m.llamadas.length;

    for (let i = 0; i < 8; i++) m.cola.push(llama('listar_categorias'));
    const r = await m.msg('mensaje que se cicla');
    expect(r.texto).toContain('No pude leer eso ahora');
    expect(m.llamadas.length - n).toBe(6);
    expect(JSON.stringify(m.prisma.memoria())).toBe(antes);
  });

  it('si la IA falla responde MSG_NO_PUDE y no pierde la propuesta', async () => {
    const m = montar();
    m.prisma.categoriasFila = [{ id: 7, nombre: 'Bebidas' }];
    m.cola.push(llama('proponer_producto', cocaNueva()), dice('ok'));
    await m.msg('agrega coca');
    const antes = JSON.stringify(m.prisma.memoria());
    m.cola.push(new ErrorLlm('cuota'));
    const r = await m.msg('otra cosa');
    expect(r.texto).toContain('No pude leer eso ahora');
    expect(JSON.stringify(m.prisma.memoria())).toBe(antes);
  });

  it('si el modelo dice que guardó, el código aclara que todavía no', async () => {
    const m = montar();
    m.cola.push(dice('Listo, ya lo guardé.'));
    const r = await m.msg('registra la compra');
    expect(r.texto).toContain('todavía no se guardó nada');
  });

  it('la memoria guarda los últimos 12 turnos y el historial viaja al modelo', async () => {
    const m = montar();
    for (let i = 1; i <= 8; i++) {
      m.cola.push(dice(`respuesta ${i}`));
      await m.msg(`mensaje número ${i}`);
    }
    const turnos = m.prisma.memoria().turnos as {
      rol: string;
      texto: string;
    }[];
    expect(turnos).toHaveLength(12);
    expect(turnos[0]).toEqual({ rol: 'dueña', texto: 'mensaje número 3' });
    expect(turnos.at(-1)).toEqual({ rol: 'bot', texto: 'respuesta 8' });
    const previos = m.llamadas[7].filter((x) => x.role !== 'system');
    expect(previos[0]).toMatchObject({
      role: 'user',
      content: 'mensaje número 2',
    });
    expect(previos[1]).toMatchObject({
      role: 'assistant',
      content: 'respuesta 2',
    });
  });

  it('los textos largos se recortan en la memoria', async () => {
    const m = montar();
    m.cola.push(dice('ok'));
    await m.msg('x'.repeat(2000));
    expect(m.prisma.memoria().turnos[0].texto.length).toBeLessThanOrEqual(600);
  });

  it('una foto usa el modelo de visión y se anota como [foto]', async () => {
    const m = montar();
    m.cola.push(dice('Veo una factura de La Fuente.'));
    const r = await m.bot.recibirMensaje({
      chatId: 'chat-1',
      usuarioId: 1,
      texto: '',
      imagen: { base64: 'AAAA', mime: 'image/jpeg' },
    });
    expect(r.texto).toContain('Veo una factura');
    expect(m.opciones[0].vision).toBe(true);
    const ultimo = m.llamadas[0].at(-1) as { content: { type: string }[] };
    expect(ultimo.content.map((p) => p.type)).toEqual(['text', 'image_url']);
    expect(m.prisma.memoria().turnos[0].texto).toBe('[foto]');
    expect(JSON.stringify(m.prisma.memoria())).not.toContain('AAAA');
  });

  it('una foto muy pesada no llega a la IA', async () => {
    const m = montar();
    const r = await m.bot.recibirMensaje({
      chatId: 'chat-1',
      usuarioId: 1,
      imagen: { base64: 'A'.repeat(10_000_001), mime: 'image/jpeg' },
    });
    expect(r.texto).toContain('muy pesada');
    expect(m.llamadas).toHaveLength(0);
  });
});
