import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHmac } from 'crypto';
import request from 'supertest';
import { AppModule } from './../src/app.module';
import { BOT_NUCLEO } from './../src/bot/nucleo/contrato';
import { WhatsappApi } from './../src/bot/whatsapp/whatsapp.api';
import { iniciarEnLoopback } from './helpers/e2e-setup';

const APP_SECRET = 'secreto-de-app-de-prueba';
const VERIFY_TOKEN = 'verify-token-de-prueba-123456';
const PHONE_ID = '1122334455';

const firma = (cuerpo: string, secreto = APP_SECRET) =>
  `sha256=${createHmac('sha256', secreto).update(cuerpo).digest('hex')}`;

const ENV_USADAS = [
  'WHATSAPP_MODO',
  'WHATSAPP_TOKEN',
  'WHATSAPP_PHONE_NUMBER_ID',
  'WHATSAPP_APP_SECRET',
  'WHATSAPP_VERIFY_TOKEN',
  'WHATSAPP_USUARIOS',
];

describe('/whatsapp/webhook (e2e)', () => {
  const nucleo = {
    recibirMensaje: jest.fn().mockResolvedValue({ texto: 'listo' }),
    recibirAccion: jest.fn().mockResolvedValue({ texto: 'hecho' }),
  };
  const fetchFalso = jest.fn(() =>
    Promise.resolve(new Response(JSON.stringify({ messages: [{ id: 'x' }] }))),
  );
  const envPrevio = { ...process.env };

  async function crearApp(): Promise<INestApplication> {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(BOT_NUCLEO)
      .useValue(nucleo)
      .overrideProvider(WhatsappApi)
      .useValue(
        new WhatsappApi(
          'token-de-prueba',
          PHONE_ID,
          fetchFalso as unknown as typeof fetch,
        ),
      )
      .compile();
    // Igual que main.ts: la firma se verifica sobre el cuerpo crudo.
    const app = moduleFixture.createNestApplication({ rawBody: true });
    await iniciarEnLoopback(app);
    return app;
  }

  afterAll(() => {
    for (const k of ENV_USADAS) {
      if (envPrevio[k] === undefined) delete process.env[k];
      else process.env[k] = envPrevio[k];
    }
  });

  describe('modo webhook', () => {
    let app: INestApplication;

    beforeAll(async () => {
      process.env.WHATSAPP_MODO = 'webhook';
      process.env.WHATSAPP_TOKEN = 'token-de-prueba';
      process.env.WHATSAPP_PHONE_NUMBER_ID = PHONE_ID;
      process.env.WHATSAPP_APP_SECRET = APP_SECRET;
      process.env.WHATSAPP_VERIFY_TOKEN = VERIFY_TOKEN;
      app = await crearApp();
      // El admin sembrado se llama "admin"; el e2e lo autoriza como usuario de WhatsApp.
      process.env.WHATSAPP_USUARIOS = '50370001234:admin';
    });

    afterAll(async () => {
      await app.close();
    });

    const cuerpo = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'WABA',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { phone_number_id: PHONE_ID },
                messages: [
                  {
                    id: 'wamid.e2e-1',
                    from: '50370001234',
                    type: 'text',
                    text: { body: '5 libras de frijol' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });

    const post = (c: string, f?: string) => {
      const r = request(app.getHttpServer())
        .post('/whatsapp/webhook')
        .set('Content-Type', 'application/json');
      if (f) r.set('X-Hub-Signature-256', f);
      return r.send(c);
    };

    it('GET con el token bueno devuelve el reto', async () => {
      const res = await request(app.getHttpServer())
        .get('/whatsapp/webhook')
        .query({
          'hub.mode': 'subscribe',
          'hub.verify_token': VERIFY_TOKEN,
          'hub.challenge': '987654321',
        })
        .expect(200);
      expect(res.text).toBe('987654321');
    });

    it('GET con el token malo -> 403', async () => {
      await request(app.getHttpServer())
        .get('/whatsapp/webhook')
        .query({
          'hub.mode': 'subscribe',
          'hub.verify_token': 'incorrecto',
          'hub.challenge': '1',
        })
        .expect(403);
    });

    it('POST sin firma o con firma mala -> 401', async () => {
      await post(cuerpo).expect(401);
      await post(cuerpo, firma(cuerpo, 'otro-secreto')).expect(401);
      await post(cuerpo, 'sha256=' + 'b'.repeat(64)).expect(401);
      expect(nucleo.recibirMensaje).not.toHaveBeenCalled();
    });

    it('POST con la firma buena -> 200 y llama al núcleo', async () => {
      await post(cuerpo, firma(cuerpo)).expect(200);
      for (
        let i = 0;
        i < 50 && nucleo.recibirMensaje.mock.calls.length === 0;
        i++
      ) {
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(nucleo.recibirMensaje).toHaveBeenCalledWith(
        expect.objectContaining({
          chatId: 'wa:50370001234',
          texto: '5 libras de frijol',
        }),
      );
    });
  });

  describe('modo apagado', () => {
    let app: INestApplication;

    beforeAll(async () => {
      for (const k of ENV_USADAS) delete process.env[k];
      app = await crearApp();
    });

    afterAll(async () => {
      await app.close();
    });

    it('GET y POST -> 404', async () => {
      await request(app.getHttpServer())
        .get('/whatsapp/webhook')
        .query({
          'hub.mode': 'subscribe',
          'hub.verify_token': VERIFY_TOKEN,
          'hub.challenge': '1',
        })
        .expect(404);
      const cuerpo = '{}';
      await request(app.getHttpServer())
        .post('/whatsapp/webhook')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', firma(cuerpo))
        .send(cuerpo)
        .expect(404);
    });
  });
});
