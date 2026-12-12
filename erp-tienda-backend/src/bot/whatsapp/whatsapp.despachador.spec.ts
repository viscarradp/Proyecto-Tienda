import type { BotNucleo } from '../nucleo/contrato';
import {
  ArchivoGrandeError,
  ArchivoTipoError,
  WhatsappApiError,
  type WhatsappApi,
} from './whatsapp.api';
import {
  MAX_IDS_VISTOS,
  MSG_ERROR,
  MSG_IMAGEN_FALLO,
  MSG_IMAGEN_GRANDE,
  MSG_NO_ADMIN,
  MSG_NO_ENTIENDO,
  WhatsappDespachador,
} from './whatsapp.despachador';
import type { WaMensaje, WaPayload } from './whatsapp.tipos';

interface UsuarioFalso {
  id: number;
  rol: string;
  activo: boolean;
}

const PHONE_ID = '999111';

function montar(usuarios: Record<string, UsuarioFalso>) {
  const api = {
    enviar: jest
      .fn<Promise<void>, [string, string, unknown?]>()
      .mockResolvedValue(undefined),
    enviarTexto: jest
      .fn<Promise<void>, [string, string]>()
      .mockResolvedValue(undefined),
    marcarLeidoEscribiendo: jest.fn().mockResolvedValue(undefined),
    descargarMedio: jest.fn<
      Promise<{ buffer: Buffer; mime: string }>,
      [string, number, readonly string[]]
    >(),
    enmascarar: (t: string) => t,
  };
  const nucleo = {
    recibirMensaje: jest.fn().mockResolvedValue({ texto: 'ok' }),
    recibirAccion: jest.fn().mockResolvedValue({ texto: 'hecho' }),
  };
  const prisma = {
    usuarios: {
      findUnique: jest.fn(({ where }: { where: { nombre: string } }) =>
        Promise.resolve(usuarios[where.nombre] ?? null),
      ),
    },
  };
  const d = new WhatsappDespachador(
    api as unknown as WhatsappApi,
    prisma as never,
    nucleo as unknown as BotNucleo,
  );
  return { d, api, nucleo };
}

let contador = 0;
const mensaje = (extra: Partial<WaMensaje>, from = '50370001234'): WaMensaje =>
  ({
    id: `wamid.${++contador}`,
    from,
    type: 'text',
    ...extra,
  }) as WaMensaje;

const payload = (
  mensajes: WaMensaje[],
  phoneNumberId: string | undefined = PHONE_ID,
): WaPayload => ({
  object: 'whatsapp_business_account',
  entry: [
    {
      id: 'WABA',
      changes: [
        {
          field: 'messages',
          value: {
            messaging_product: 'whatsapp',
            metadata:
              phoneNumberId === undefined
                ? undefined
                : { phone_number_id: phoneNumberId },
            messages: mensajes,
          },
        },
      ],
    },
  ],
});

const texto = (body: string, from?: string) =>
  mensaje({ type: 'text', text: { body } }, from);

describe('WhatsappDespachador', () => {
  const previo = {
    usuarios: process.env.WHATSAPP_USUARIOS,
    phone: process.env.WHATSAPP_PHONE_NUMBER_ID,
  };
  beforeEach(() => {
    process.env.WHATSAPP_USUARIOS =
      '50370001234:dueña,50377778888:cajero,50360000000:inactivo';
    process.env.WHATSAPP_PHONE_NUMBER_ID = PHONE_ID;
  });
  afterAll(() => {
    for (const [k, v] of [
      ['WHATSAPP_USUARIOS', previo.usuarios],
      ['WHATSAPP_PHONE_NUMBER_ID', previo.phone],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const usuarios = {
    dueña: { id: 1, rol: 'ADMIN', activo: true },
    cajero: { id: 2, rol: 'CAJERO', activo: true },
    inactivo: { id: 3, rol: 'ADMIN', activo: false },
  };

  describe('autorización', () => {
    it('a un desconocido le da su número', async () => {
      const { d, api, nucleo } = montar(usuarios);
      await d.procesar(payload([texto('hola', '50355550000')]));
      expect(api.enviarTexto).toHaveBeenCalledTimes(1);
      const [para, msg] = api.enviarTexto.mock.calls[0];
      expect(para).toBe('50355550000');
      expect(msg).toContain('Todavía no estás autorizado');
      expect(msg).toContain('50355550000');
      expect(nucleo.recibirMensaje).not.toHaveBeenCalled();
    });

    it('un usuario inactivo recibe el aviso de no autorizado', async () => {
      const { d, api, nucleo } = montar(usuarios);
      await d.procesar(payload([texto('hola', '50360000000')]));
      expect(api.enviarTexto.mock.calls[0][1]).toContain(
        'Todavía no estás autorizado',
      );
      expect(nucleo.recibirMensaje).not.toHaveBeenCalled();
    });

    it('rechaza a quien no es ADMIN', async () => {
      const { d, api, nucleo } = montar(usuarios);
      await d.procesar(payload([texto('hola', '50377778888')]));
      expect(api.enviarTexto).toHaveBeenCalledWith('50377778888', MSG_NO_ADMIN);
      expect(nucleo.recibirMensaje).not.toHaveBeenCalled();
    });

    it('acepta números escritos con + o espacios en WHATSAPP_USUARIOS', async () => {
      process.env.WHATSAPP_USUARIOS = '+503 7000 1234:dueña';
      const { d, nucleo } = montar(usuarios);
      await d.procesar(payload([texto('hola')]));
      expect(nucleo.recibirMensaje).toHaveBeenCalledTimes(1);
    });
  });

  describe('qué mensajes se procesan', () => {
    it('ignora los statuses', async () => {
      const { d, api, nucleo } = montar(usuarios);
      await d.procesar({
        entry: [
          {
            changes: [
              {
                value: {
                  metadata: { phone_number_id: PHONE_ID },
                  statuses: [{ id: 'wamid.s', status: 'delivered' }],
                },
              },
            ],
          },
        ],
      });
      expect(api.enviarTexto).not.toHaveBeenCalled();
      expect(nucleo.recibirMensaje).not.toHaveBeenCalled();
    });

    it('ignora otro phone_number_id', async () => {
      const { d, api, nucleo } = montar(usuarios);
      await d.procesar(payload([texto('hola')], 'OTRO'));
      expect(api.enviarTexto).not.toHaveBeenCalled();
      expect(nucleo.recibirMensaje).not.toHaveBeenCalled();
    });

    it('descarta el mismo wamid reenviado', async () => {
      const { d, nucleo } = montar(usuarios);
      const m = texto('hola');
      await d.procesar(payload([m]));
      await d.procesar(payload([m]));
      expect(nucleo.recibirMensaje).toHaveBeenCalledTimes(1);
    });

    it('recuerda solo los últimos ids (acotado)', async () => {
      const { d, nucleo } = montar(usuarios);
      const primero = texto('primero');
      await d.procesar(payload([primero]));
      for (let i = 0; i < MAX_IDS_VISTOS; i++) {
        await d.procesar(payload([mensaje({ type: 'reaction' })]));
      }
      nucleo.recibirMensaje.mockClear();
      await d.procesar(payload([primero]));
      expect(nucleo.recibirMensaje).toHaveBeenCalledTimes(1);
    });

    it('ignora reacciones y unsupported (p. ej. envoltorio de álbum) sin responder nada', async () => {
      const { d, api, nucleo } = montar(usuarios);
      await d.procesar(payload([mensaje({ type: 'reaction' })]));
      await d.procesar(payload([mensaje({ type: 'reaction' }, '50355550000')]));
      await d.procesar(payload([mensaje({ type: 'unsupported' })]));
      expect(api.enviar).not.toHaveBeenCalled();
      expect(api.enviarTexto).not.toHaveBeenCalled();
      expect(api.marcarLeidoEscribiendo).not.toHaveBeenCalled();
      expect(nucleo.recibirMensaje).not.toHaveBeenCalled();
      expect(nucleo.recibirAccion).not.toHaveBeenCalled();
    });

    it('un payload vacío o raro no rompe', async () => {
      const { d } = montar(usuarios);
      await expect(d.procesar({})).resolves.toBeUndefined();
      await expect(
        d.procesar({ entry: [{ changes: [{}] }] }),
      ).resolves.toBeUndefined();
    });
  });

  describe('texto', () => {
    it('texto -> núcleo con chatId wa:<número> y responde con sus botones', async () => {
      const { d, api, nucleo } = montar(usuarios);
      const botones = [[{ texto: 'Guardar', datos: 'g' }]];
      nucleo.recibirMensaje.mockResolvedValueOnce({
        texto: 'Borrador',
        botones,
      });
      const m = texto('10 libras de arroz');
      await d.procesar(payload([m]));
      expect(nucleo.recibirMensaje).toHaveBeenCalledWith({
        chatId: 'wa:50370001234',
        usuarioId: 1,
        texto: '10 libras de arroz',
      });
      expect(api.marcarLeidoEscribiendo).toHaveBeenCalledWith(m.id);
      expect(api.enviar).toHaveBeenCalledWith(
        '50370001234',
        'Borrador',
        botones,
      );
    });

    it('si "escribiendo" falla, sigue y responde', async () => {
      const { d, api, nucleo } = montar(usuarios);
      api.marcarLeidoEscribiendo.mockRejectedValue(new Error('no se pudo'));
      await d.procesar(payload([texto('hola')]));
      expect(nucleo.recibirMensaje).toHaveBeenCalledTimes(1);
      expect(api.enviar).toHaveBeenCalledTimes(1);
    });

    it('si el núcleo falla responde un aviso genérico', async () => {
      const { d, api, nucleo } = montar(usuarios);
      nucleo.recibirMensaje.mockRejectedValueOnce(new Error('boom'));
      await d.procesar(payload([texto('hola')]));
      expect(api.enviarTexto).toHaveBeenCalledWith('50370001234', MSG_ERROR);
    });
  });

  describe('imágenes', () => {
    it('imagen -> descarga y manda base64 con su caption', async () => {
      const { d, api, nucleo } = montar(usuarios);
      api.descargarMedio.mockResolvedValue({
        buffer: Buffer.from('hola'),
        mime: 'image/jpeg',
      });
      await d.procesar(
        payload([
          mensaje({
            type: 'image',
            image: { id: 'MED1', mime_type: 'image/jpeg', caption: 'factura' },
          }),
        ]),
      );
      expect(api.descargarMedio).toHaveBeenCalledWith('MED1', 5 * 1024 * 1024, [
        'image/jpeg',
        'image/png',
      ]);
      expect(nucleo.recibirMensaje).toHaveBeenCalledWith({
        chatId: 'wa:50370001234',
        usuarioId: 1,
        imagen: {
          base64: Buffer.from('hola').toString('base64'),
          mime: 'image/jpeg',
        },
        texto: 'factura',
      });
    });

    it('documento jpeg/png se trata como foto', async () => {
      const { d, api, nucleo } = montar(usuarios);
      api.descargarMedio.mockResolvedValue({
        buffer: Buffer.from('x'),
        mime: 'image/png',
      });
      await d.procesar(
        payload([
          mensaje({
            type: 'document',
            document: { id: 'D1', mime_type: 'image/png' },
          }),
        ]),
      );
      expect(nucleo.recibirMensaje).toHaveBeenCalledTimes(1);
    });

    it('documento con mime no permitido: no se entiende y no se descarga', async () => {
      const { d, api, nucleo } = montar(usuarios);
      await d.procesar(
        payload([
          mensaje({
            type: 'document',
            document: { id: 'D2', mime_type: 'application/pdf' },
          }),
        ]),
      );
      expect(api.descargarMedio).not.toHaveBeenCalled();
      expect(nucleo.recibirMensaje).not.toHaveBeenCalled();
      expect(api.enviarTexto).toHaveBeenCalledWith(
        '50370001234',
        MSG_NO_ENTIENDO,
      );
    });

    it('imagen de más de 5 MB: le pide mandarla más liviana', async () => {
      const { d, api, nucleo } = montar(usuarios);
      api.descargarMedio.mockRejectedValue(new ArchivoGrandeError('grande'));
      await d.procesar(
        payload([mensaje({ type: 'image', image: { id: 'G' } })]),
      );
      expect(api.enviarTexto).toHaveBeenCalledWith(
        '50370001234',
        MSG_IMAGEN_GRANDE,
      );
      expect(nucleo.recibirMensaje).not.toHaveBeenCalled();
    });

    it('imagen de un tipo no permitido (p. ej. webp): no se entiende', async () => {
      const { d, api } = montar(usuarios);
      api.descargarMedio.mockRejectedValue(new ArchivoTipoError('tipo'));
      await d.procesar(
        payload([mensaje({ type: 'image', image: { id: 'W' } })]),
      );
      expect(api.enviarTexto).toHaveBeenCalledWith(
        '50370001234',
        MSG_NO_ENTIENDO,
      );
    });

    it('si la descarga falla avisa que no pudo bajar la foto', async () => {
      const { d, api, nucleo } = montar(usuarios);
      api.descargarMedio.mockRejectedValue(new WhatsappApiError('red'));
      await d.procesar(
        payload([mensaje({ type: 'image', image: { id: 'F' } })]),
      );
      expect(api.enviarTexto).toHaveBeenCalledWith(
        '50370001234',
        MSG_IMAGEN_FALLO,
      );
      expect(nucleo.recibirMensaje).not.toHaveBeenCalled();
    });

    it('agrupa varias fotos seguidas (álbum) en una sola llamada con imagenes', async () => {
      const { d, api, nucleo } = montar(usuarios);
      d.esperaAlbumMs = 30;
      api.descargarMedio
        .mockResolvedValueOnce({
          buffer: Buffer.from('frente'),
          mime: 'image/jpeg',
        })
        .mockResolvedValueOnce({
          buffer: Buffer.from('codigo'),
          mime: 'image/png',
        });
      const p1 = d.procesar(
        payload([
          mensaje({
            type: 'image',
            image: { id: 'A1', mime_type: 'image/jpeg', caption: 'compré 4' },
          }),
        ]),
      );
      const p2 = d.procesar(
        payload([
          mensaje({
            type: 'image',
            image: { id: 'A2', mime_type: 'image/png' },
          }),
        ]),
      );
      await Promise.all([p1, p2]);
      expect(nucleo.recibirMensaje).toHaveBeenCalledTimes(1);
      expect(nucleo.recibirMensaje).toHaveBeenCalledWith({
        chatId: 'wa:50370001234',
        usuarioId: 1,
        imagenes: [
          {
            base64: Buffer.from('frente').toString('base64'),
            mime: 'image/jpeg',
          },
          {
            base64: Buffer.from('codigo').toString('base64'),
            mime: 'image/png',
          },
        ],
        texto: 'compré 4',
      });
    });
  });

  describe('botones y otros tipos', () => {
    it('button_reply -> recibirAccion con el id como datos', async () => {
      const { d, api, nucleo } = montar(usuarios);
      await d.procesar(
        payload([
          mensaje({
            type: 'interactive',
            interactive: {
              type: 'button_reply',
              button_reply: { id: 'guardar:abc1234567', title: 'Sí, guardar' },
            },
          }),
        ]),
      );
      expect(nucleo.recibirAccion).toHaveBeenCalledWith({
        chatId: 'wa:50370001234',
        usuarioId: 1,
        datos: 'guardar:abc1234567',
      });
      expect(nucleo.recibirMensaje).not.toHaveBeenCalled();
      expect(api.enviar).toHaveBeenCalledWith(
        '50370001234',
        'hecho',
        undefined,
      );
    });

    it('list_reply también llega como acción', async () => {
      const { d, nucleo } = montar(usuarios);
      await d.procesar(
        payload([
          mensaje({
            type: 'interactive',
            interactive: {
              type: 'list_reply',
              list_reply: { id: 'pago:BOVEDA', title: 'Bóveda' },
            },
          }),
        ]),
      );
      expect(nucleo.recibirAccion).toHaveBeenCalledWith(
        expect.objectContaining({ datos: 'pago:BOVEDA' }),
      );
    });

    it('audio y otros tipos: "por ahora entiendo texto y fotos"', async () => {
      const { d, api, nucleo } = montar(usuarios);
      await d.procesar(payload([mensaje({ type: 'audio' })]));
      await d.procesar(payload([mensaje({ type: 'sticker' })]));
      expect(api.enviarTexto).toHaveBeenCalledTimes(2);
      expect(api.enviarTexto).toHaveBeenLastCalledWith(
        '50370001234',
        MSG_NO_ENTIENDO,
      );
      expect(nucleo.recibirMensaje).not.toHaveBeenCalled();
      expect(nucleo.recibirAccion).not.toHaveBeenCalled();
    });
  });

  describe('orden', () => {
    it('procesa en orden por chat, y chats distintos no se esperan', async () => {
      process.env.WHATSAPP_USUARIOS = '50370001234:dueña,50370005678:dueña';
      const { d, nucleo } = montar(usuarios);
      const eventos: string[] = [];
      let soltarPrimero!: () => void;
      nucleo.recibirMensaje.mockImplementation(
        ({ texto: t, chatId }: { texto: string; chatId: string }) => {
          eventos.push(`ini:${chatId}:${t}`);
          if (t === 'uno') {
            return new Promise((resolve) => {
              soltarPrimero = () => {
                eventos.push('fin:uno');
                resolve({ texto: 'r' });
              };
            });
          }
          return Promise.resolve({ texto: 'r' });
        },
      );
      const p1 = d.procesar(payload([texto('uno', '50370001234')]));
      const p2 = d.procesar(payload([texto('dos', '50370001234')]));
      const p3 = d.procesar(payload([texto('otro', '50370005678')]));
      await p3;
      expect(eventos).toContain('ini:wa:50370005678:otro');
      expect(eventos).not.toContain('ini:wa:50370001234:dos');
      soltarPrimero();
      await Promise.all([p1, p2]);
      expect(eventos.indexOf('fin:uno')).toBeLessThan(
        eventos.indexOf('ini:wa:50370001234:dos'),
      );
    });
  });
});
