/* eslint-disable @typescript-eslint/no-unsafe-member-access -- dobles de prueba con datos JSON sin tipo */
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { BotNucleoModule } from '../src/bot/nucleo/bot-nucleo.module';
import {
  BOT_NUCLEO,
  BotNucleo,
  RespuestaBot,
} from '../src/bot/nucleo/contrato';
import {
  CLIENTE_LLM,
  ClienteLlm,
  MensajeLlm,
  RespuestaChat,
} from '../src/bot/nucleo/llm/cliente-llm';
import {
  ensureNoOpenShift,
  iniciarEnLoopback,
  limpiarBaseDeDatos,
  loginAsAdmin,
} from './helpers/e2e-setup';

interface WithId {
  id: number;
}

/** IA falsa con guion (sin red): respuestas de chat, con o sin llamadas a herramientas. */
class LlmFalso implements ClienteLlm {
  guion: RespuestaChat[] = [];
  llamadas: MensajeLlm[][] = [];
  chat(mensajes: MensajeLlm[]): Promise<RespuestaChat> {
    this.llamadas.push([...mensajes]);
    const siguiente = this.guion.shift();
    if (siguiente === undefined) return Promise.reject(new Error('sin guion'));
    return Promise.resolve(siguiente);
  }
}

let contador = 0;
const dice = (texto: string): RespuestaChat => ({ texto, llamadas: [] });
const llama = (
  nombre: string,
  args: Record<string, unknown> = {},
): RespuestaChat => ({
  texto: null,
  llamadas: [
    {
      id: `llamada_${++contador}`,
      nombre,
      argumentos: JSON.stringify(args),
    },
  ],
});

describe('Asistente del bot (agente con herramientas) (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let bot: BotNucleo;
  let admin: string;
  let usuarioId: number;
  let categoriaId: number;
  const llm = new LlmFalso();
  const sufijo = Date.now();
  const chatId = `asistente-${sufijo}`;

  const http = () => request(app.getHttpServer());
  const auth = () => ({ Authorization: `Bearer ${admin}` });
  const msg = (texto: string): Promise<RespuestaBot> =>
    bot.recibirMensaje({ chatId, usuarioId, texto });
  const accion = (datos: string): Promise<RespuestaBot> =>
    bot.recibirAccion({ chatId, usuarioId, datos });
  const datos = (r: RespuestaBot) =>
    (r.botones ?? []).flat().map((b) => b.datos);
  const boton = (r: RespuestaBot, prefijo: string) => {
    const d = datos(r).find((x) => x.startsWith(prefijo));
    if (!d) throw new Error(`la respuesta no trae el botón ${prefijo}`);
    return d;
  };
  /** Resultados de herramientas que recibió el modelo en su llamada n. */
  const resultadosTool = (n: number) =>
    llm.llamadas[n]
      .filter((m) => m.role === 'tool')
      .map(
        (m) =>
          JSON.parse((m as { content: string }).content) as Record<string, any>,
      );

  const colas = (extra: Record<string, unknown> = {}) => ({
    nombre: `Colas de cabello ${sufijo}`,
    descripcion_presentacion: 'Unidad',
    factor: 1,
    cantidad: 20,
    precio_unitario: 0.1,
    presentaciones_venta: [
      { descripcion: 'Unidad', factor: 1, precio_venta: 0.25 },
    ],
    ...extra,
  });
  const paquete = {
    descripcion: 'Paquete de 3',
    factor: 3,
    precio_venta: 0.65,
  };

  beforeAll(async () => {
    await limpiarBaseDeDatos();
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule, BotNucleoModule],
    })
      .overrideProvider(CLIENTE_LLM)
      .useValue(llm)
      .compile();
    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await iniciarEnLoopback(app);
    prisma = app.get(PrismaService);
    bot = app.get<BotNucleo>(BOT_NUCLEO);
    admin = await loginAsAdmin(app);
    await ensureNoOpenShift(app, admin);
    usuarioId = (
      await prisma.usuarios.findUniqueOrThrow({ where: { nombre: 'admin' } })
    ).id;
    const cat = await http()
      .post('/categorias')
      .set(auth())
      .send({ nombre: `Asistente-Bebidas-${sufijo}` });
    categoriaId = (cat.body as WithId).id;
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(async () => {
    await prisma.bot_conversaciones.deleteMany({ where: { chat_id: chatId } });
    llm.guion = [];
    llm.llamadas = [];
  });

  it('1. "hola" → el agente saluda y adjunta el menú', async () => {
    llm.guion.push(llama('mostrar_menu'), dice('¡Hola! ¿Qué hacemos hoy?'));
    const r = await msg('hola');
    expect(r.texto).toBe('¡Hola! ¿Qué hacemos hoy?');
    expect(datos(r)).toEqual(['menu:compra', 'menu:producto', 'menu:ayuda']);
    expect(r.texto).not.toContain('Total $0.00');
  });

  it('2. "menú" y /start dan el menú sin llamar a la IA; el botón le pasa una intención', async () => {
    expect((await msg('menú')).texto).toContain('¿Qué quieres hacer hoy?');
    expect((await msg('/start')).texto).toContain('¿Qué quieres hacer hoy?');
    expect(llm.llamadas).toHaveLength(0);

    llm.guion.push(dice('¡Va! ¿Cómo se llama el producto?'));
    await accion('menu:producto');
    expect(JSON.stringify(llm.llamadas[0])).toContain(
      'Quiero agregar un nuevo producto.',
    );
  });

  it('3. compra por impulso → guardar → producto con 2 presentaciones, lote y movimiento', async () => {
    const nombre = `Colas de cabello ${sufijo}`;
    llm.guion.push(
      llama('buscar_productos', { texto: nombre }),
      llama('proponer_compra', {
        proveedor: 'Los chinos',
        lineas: [],
        productos_nuevos: [colas()],
      }),
      dice('Te lo dejo preparado. ¿De dónde salió el dinero?'),
    );
    const r1 = await msg(
      `Estaba en los chinos y compré 20 ${nombre} a 0.10 cada una, las quiero vender a 0.25`,
    );
    // La búsqueda real no encontró nada y el resumen lo arma el código.
    expect(resultadosTool(1)[0]).toMatchObject({ total: 0, resultados: [] });
    expect(r1.texto).toContain('20 unidades a $0.1000');
    expect(r1.texto).toContain(
      'Se vende: Unidad a $0.25 (ganancia $0.15 por unidad)',
    );
    expect(r1.texto).toContain('Me falta:');
    expect(datos(r1).some((d) => d.startsWith('guardar'))).toBe(false);
    expect(await prisma.productos.count({ where: { nombre } })).toBe(0);

    // "De la bóveda" y además otra presentación.
    llm.guion.push(
      llama('proponer_compra', {
        proveedor: 'Los chinos',
        origen_pago: 'BOVEDA',
        lineas: [],
        productos_nuevos: [
          colas({
            presentaciones_venta: [
              { descripcion: 'Unidad', factor: 1, precio_venta: 0.25 },
              paquete,
            ],
          }),
        ],
      }),
      dice('Revisa el resumen y confirma con el botón.'),
    );
    const r2 = await msg('de la bóveda, y también paquete de 3 a 0.65');
    expect(r2.texto).toContain(
      'Se vende: Paquete de 3 a $0.65 (ganancia $0.35 por paquete de 3)',
    );
    const g = await accion(boton(r2, 'guardar:'));
    const compraId = Number(/compra #(\d+)/.exec(g.texto)![1]);
    expect(g.texto).toContain(`Productos nuevos creados: ${nombre}`);
    expect(datos(g)).toEqual([`deshacer:${compraId}`, 'menu:inicio']);

    const producto = await prisma.productos.findFirstOrThrow({
      where: { nombre },
      include: {
        presentaciones: { orderBy: { id: 'asc' } },
        lotes_inventario: true,
      },
    });
    expect(producto.por_revisar).toBe(true);
    expect(producto.presentaciones.map((p) => p.descripcion)).toEqual([
      'Unidad',
      'Paquete de 3',
    ]);
    expect(
      producto.presentaciones.map((p) => Number(p.factor_conversion)),
    ).toEqual([1, 3]);
    expect(producto.presentaciones.map((p) => Number(p.precio_venta))).toEqual([
      0.25, 0.65,
    ]);
    expect(producto.lotes_inventario).toHaveLength(1);
    expect(Number(producto.lotes_inventario[0].cantidad_inicial)).toBe(20);
    expect(Number(producto.lotes_inventario[0].cantidad_disponible)).toBe(20);
    expect(
      Number(producto.lotes_inventario[0].costo_unitario_adquisicion),
    ).toBe(0.1);
    const mov = await prisma.movimientos_financieros.findFirstOrThrow({
      where: { compra_id: compraId },
    });
    expect(mov.tipo_movimiento).toBe('PAGO_PROVEEDOR');
    expect(mov.cuenta_origen).toBe('BOVEDA');
    expect(Number(mov.monto)).toBe(2);
    expect(
      await prisma.bot_conversaciones.count({ where: { chat_id: chatId } }),
    ).toBe(0);
  });

  it('3b. con categoría y de su bolsa (capital): el producto queda en su categoría', async () => {
    const nombre = `Ganchos ${sufijo}`;
    llm.guion.push(
      llama('proponer_compra', {
        proveedor: 'Los chinos',
        origen_pago: 'CAPITAL',
        productos_nuevos: [
          colas({
            nombre,
            categoria_id: categoriaId,
            cantidad: 10,
            precio_unitario: 0.2,
          }),
        ],
      }),
      dice('Listo para confirmar.'),
    );
    const r = await msg(`compré 10 ${nombre} a 0.20, de mi bolsa`);
    expect(r.texto).toContain('se crea en «Asistente-Bebidas-');
    await accion(boton(r, 'guardar:'));
    const producto = await prisma.productos.findFirstOrThrow({
      where: { nombre },
      include: { lotes_inventario: true },
    });
    expect(producto.categoria_id).toBe(categoriaId);
    expect(producto.por_revisar).toBe(false);
    expect(Number(producto.lotes_inventario[0].cantidad_inicial)).toBe(10);
  });

  it('4. producto existente → el agente pregunta y NO se crea un duplicado', async () => {
    const nombre = `Coca-Cola 600 ml ${sufijo}`;
    const existente = await http()
      .post('/productos')
      .set(auth())
      .send({
        nombre,
        categoria_id: categoriaId,
        presentaciones: [
          { descripcion: 'Unidad', factor_conversion: 1, precio_venta: 0.7 },
        ],
      });
    expect(existente.status).toBe(201);

    llm.guion.push(
      llama('buscar_productos', { texto: nombre }),
      dice(`Ya tienes «${nombre}» a $0.70. ¿Es otro producto?`),
    );
    const r = await msg(`Agrega ${nombre} a 0.75`);
    expect(r.texto).toContain('¿Es otro producto?');
    expect(r.botones).toBeUndefined();
    expect(resultadosTool(1)[0].resultados[0]).toMatchObject({
      nombre,
      activo: true,
      presentaciones: [{ descripcion: 'Unidad', precio_venta: 0.7 }],
    });
    expect(await prisma.productos.count({ where: { nombre } })).toBe(1);
  });

  it('5. proponer producto → guardar → deshacer', async () => {
    const nombre = `Fanta ${sufijo}`;
    const codigo = `${sufijo}7`;
    llm.guion.push(
      llama('listar_categorias'),
      llama('proponer_producto', {
        nombre,
        categoria_id: categoriaId,
        presentaciones: [
          {
            descripcion: 'Unidad',
            factor: 1,
            precio_venta: 0.5,
            codigo_barras: codigo,
          },
          { descripcion: 'Docena', factor: 12, precio_venta: 5.5 },
        ],
      }),
      dice('Te lo dejo listo para confirmar.'),
    );
    const r = await msg(`Agrega ${nombre}, la vendo a 0.50 y la docena a 5.50`);
    expect(resultadosTool(1)[0].categorias).toEqual(
      expect.arrayContaining([
        { id: categoriaId, nombre: `Asistente-Bebidas-${sufijo}` },
      ]),
    );
    expect(r.texto).toContain('Se vende: Docena (12 unidades) a $5.50');
    expect(await prisma.productos.count({ where: { nombre } })).toBe(0);

    const listo = await accion(boton(r, 'guardarp:'));
    expect(listo.texto).toContain(
      `Listo, agregué «${nombre}» con 2 presentaciones`,
    );
    expect(listo.texto).toContain('no tiene existencias');
    const creado = await prisma.productos.findFirstOrThrow({
      where: { nombre },
      include: { presentaciones: true },
    });
    expect(creado.categoria_id).toBe(categoriaId);
    expect(creado.presentaciones).toHaveLength(2);
    expect(
      creado.presentaciones.find((p) => p.codigo_barras === codigo),
    ).toBeDefined();

    const des = await accion(boton(listo, 'deshacerp:'));
    expect(des.texto).toContain('deshice');
    expect(
      await prisma.productos.findUnique({ where: { id: creado.id } }),
    ).toBeNull();
  });

  it('6. código de barras repetido → conflicto y no deja guardar', async () => {
    const codigo = `${sufijo}8`;
    const base = await http()
      .post('/productos')
      .set(auth())
      .send({
        nombre: `Pepsi ${sufijo}`,
        categoria_id: categoriaId,
        presentaciones: [
          {
            descripcion: 'Unidad',
            factor_conversion: 1,
            precio_venta: 0.7,
            codigo_barras: codigo,
          },
        ],
      });
    expect(base.status).toBe(201);
    llm.guion.push(
      llama('proponer_producto', {
        nombre: `Otra cola ${sufijo}`,
        presentaciones: [
          {
            descripcion: 'Unidad',
            factor: 1,
            precio_venta: 0.8,
            codigo_barras: codigo,
          },
        ],
      }),
      dice('Ese código ya es de otro producto.'),
    );
    const r = await msg(`agrega Otra cola ${sufijo} a 0.80 código ${codigo}`);
    expect(r.texto).toContain(
      `Ese código de barras ya es de «Pepsi ${sufijo}»`,
    );
    expect(datos(r)).toEqual(['quitarcodigo', 'cancelar']);
    const sin = await accion('quitarcodigo');
    expect(boton(sin, 'guardarp:')).toMatch(/^guardarp:/);
  });

  it('7. consulta de existencias con datos reales', async () => {
    const nombre = `Frijol ${sufijo}`;
    const p = await http()
      .post('/productos')
      .set(auth())
      .send({
        nombre,
        categoria_id: categoriaId,
        presentaciones: [
          { descripcion: 'Libra', factor_conversion: 1, precio_venta: 1 },
        ],
      });
    const productoId = (p.body as WithId).id;
    const compra = await prisma.compras_inventario.create({
      data: {
        proveedor: 'Historial',
        monto_total: 5,
        estado_pago: 'PAGADO',
        origen_fondos: 'CAPITAL_DUEÑOS',
        usuario_id: usuarioId,
      },
    });
    await prisma.lotes_inventario.create({
      data: {
        producto_id: productoId,
        compra_id: compra.id,
        costo_unitario_adquisicion: 0.5,
        cantidad_inicial: 10,
        cantidad_disponible: 7,
      },
    });
    llm.guion.push(
      llama('buscar_productos', { texto: nombre }),
      dice('Te quedan 7 libras.'),
    );
    const r = await msg('¿cuánto frijol me queda?');
    expect(r.texto).toBe('Te quedan 7 libras.');
    expect(resultadosTool(1)[0].resultados[0].existencias).toBe(7);
  });

  it('8. fila vieja de compra vacía: "Quiero agregar un nuevo producto" ya no cae en modo compra', async () => {
    await prisma.bot_conversaciones.create({
      data: {
        chat_id: chatId,
        usuario_id: usuarioId,
        estado: 'BORRADOR',
        borrador: {
          proveedor: null,
          origen_pago: null,
          lineas: [],
          productos_nuevos: [],
          total_factura: null,
          preguntas: ['¿Qué compraste?', '¿Cuántos?'],
        },
      },
    });
    llm.guion.push(
      dice('¡Claro! ¿Cómo se llama el producto y a cuánto lo vendes?'),
    );
    const r = await msg('Quiero agregar un nuevo producto');
    expect(r.texto).toBe(
      '¡Claro! ¿Cómo se llama el producto y a cuánto lo vendes?',
    );
    expect(r.texto).not.toContain('¿Qué compraste?');
    expect(JSON.stringify(llm.llamadas[0])).toContain(
      'PROPUESTA ACTUAL:\\n(ninguna)',
    );
    const fila = await prisma.bot_conversaciones.findUniqueOrThrow({
      where: { chat_id: chatId },
    });
    expect((fila.borrador as { v?: number }).v).toBe(2);
  });

  it('9. fila vieja con datos de compra se conserva como propuesta', async () => {
    await prisma.bot_conversaciones.create({
      data: {
        chat_id: chatId,
        usuario_id: usuarioId,
        estado: 'BORRADOR',
        borrador: {
          proveedor: 'La Fuente',
          origen_pago: null,
          lineas: [],
          productos_nuevos: [],
          total_factura: null,
          preguntas: [],
        },
      },
    });
    const r = await msg('menú');
    expect(r.botones?.flat()[0].texto).toBe('Seguir con la compra');
  });

  it('10. el agente no puede guardar: proponer no escribe y el botón viejo no guarda', async () => {
    const nombre = `Jugo ${sufijo}`;
    const propuesta = (precio: number) =>
      llama('proponer_producto', {
        nombre,
        presentaciones: [
          { descripcion: 'Unidad', factor: 1, precio_venta: precio },
        ],
      });
    llm.guion.push(propuesta(0.5), dice('ok'));
    const r1 = await msg(`agrega ${nombre} a 0.50`);
    const viejo = boton(r1, 'guardarp:');
    llm.guion.push(propuesta(0.6), dice('ok'));
    await msg('mejor a 0.60');
    expect(await prisma.productos.count({ where: { nombre } })).toBe(0);
    const r = await accion(viejo);
    expect(r.texto).toContain('cambió después de ese mensaje');
    expect(await prisma.productos.count({ where: { nombre } })).toBe(0);
  });

  it('11. memoria: los turnos y la propuesta quedan en el jsonb, sin la foto', async () => {
    llm.guion.push(dice('Veo la factura.'));
    await bot.recibirMensaje({
      chatId,
      usuarioId,
      texto: 'mira esta factura',
      imagen: { base64: 'AAAA', mime: 'image/jpeg' },
    });
    const fila = await prisma.bot_conversaciones.findUniqueOrThrow({
      where: { chat_id: chatId },
    });
    const memoria = fila.borrador as {
      v: number;
      turnos: { rol: string; texto: string }[];
    };
    expect(memoria.turnos[0]).toEqual({
      rol: 'dueña',
      texto: '[foto] mira esta factura',
    });
    expect(JSON.stringify(memoria)).not.toContain('AAAA');
    expect(JSON.stringify(llm.llamadas[0])).toContain(
      'data:image/jpeg;base64,AAAA',
    );
  });
});
