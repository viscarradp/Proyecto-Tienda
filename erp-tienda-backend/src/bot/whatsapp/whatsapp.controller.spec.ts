import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHmac } from 'crypto';
import request from 'supertest';
import { WhatsappController } from './whatsapp.controller';
import { WhatsappService } from './whatsapp.service';

const APP_SECRET = 'secreto-de-la-app';
const VERIFY = 'verify-token-de-prueba';

const firma = (cuerpo: string, secreto = APP_SECRET) =>
  `sha256=${createHmac('sha256', secreto).update(cuerpo).digest('hex')}`;

describe('WhatsappController', () => {
  let app: INestApplication;
  const servicio = { modo: 'webhook', recibirWebhook: jest.fn() };
  const previo = {
    secret: process.env.WHATSAPP_APP_SECRET,
    verify: process.env.WHATSAPP_VERIFY_TOKEN,
  };

  beforeAll(async () => {
    process.env.WHATSAPP_APP_SECRET = APP_SECRET;
    process.env.WHATSAPP_VERIFY_TOKEN = VERIFY;
    const moduleRef = await Test.createTestingModule({
      controllers: [WhatsappController],
      providers: [{ provide: WhatsappService, useValue: servicio }],
    }).compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app.close();
    for (const [k, v] of [
      ['WHATSAPP_APP_SECRET', previo.secret],
      ['WHATSAPP_VERIFY_TOKEN', previo.verify],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  beforeEach(() => {
    servicio.modo = 'webhook';
    servicio.recibirWebhook.mockClear();
  });

  const http = () => request(app.getHttpServer());

  describe('GET /whatsapp/webhook', () => {
    it('con el token correcto devuelve el reto como texto plano', async () => {
      const res = await http()
        .get('/whatsapp/webhook')
        .query({
          'hub.mode': 'subscribe',
          'hub.verify_token': VERIFY,
          'hub.challenge': '1158201444',
        })
        .expect(200);
      expect(res.text).toBe('1158201444');
      expect(res.headers['content-type']).toContain('text/plain');
    });

    it('con token malo, sin token o con otro modo -> 403', async () => {
      await http()
        .get('/whatsapp/webhook')
        .query({
          'hub.mode': 'subscribe',
          'hub.verify_token': 'malo',
          'hub.challenge': '1',
        })
        .expect(403);
      await http()
        .get('/whatsapp/webhook')
        .query({ 'hub.mode': 'subscribe', 'hub.challenge': '1' })
        .expect(403);
      await http()
        .get('/whatsapp/webhook')
        .query({
          'hub.mode': 'unsubscribe',
          'hub.verify_token': VERIFY,
          'hub.challenge': '1',
        })
        .expect(403);
    });

    it('fuera del modo webhook -> 404', async () => {
      servicio.modo = 'apagado';
      await http()
        .get('/whatsapp/webhook')
        .query({
          'hub.mode': 'subscribe',
          'hub.verify_token': VERIFY,
          'hub.challenge': '1',
        })
        .expect(404);
    });
  });

  describe('POST /whatsapp/webhook', () => {
    const cuerpo = JSON.stringify({ object: 'whatsapp_business_account' });

    const enviar = (c: string, f?: string) => {
      const r = http()
        .post('/whatsapp/webhook')
        .set('Content-Type', 'application/json');
      if (f) r.set('X-Hub-Signature-256', f);
      return r.send(c);
    };

    it('sin firma o con firma mala -> 401 y no procesa', async () => {
      await enviar(cuerpo).expect(401);
      await enviar(cuerpo, 'sha256=' + 'a'.repeat(64)).expect(401);
      await enviar(cuerpo, firma(cuerpo, 'otro-secreto')).expect(401);
      await enviar(cuerpo, firma('{"object":"otro"}')).expect(401);
      expect(servicio.recibirWebhook).not.toHaveBeenCalled();
    });

    it('con la firma correcta -> 200 y procesa', async () => {
      await enviar(cuerpo, firma(cuerpo)).expect(200);
      expect(servicio.recibirWebhook).toHaveBeenCalledWith({
        object: 'whatsapp_business_account',
      });
    });

    it('la firma se calcula sobre el cuerpo crudo (espacios incluidos)', async () => {
      const crudo = '{ "object" :  "whatsapp_business_account" }';
      await enviar(crudo, firma(crudo)).expect(200);
    });

    it('fuera del modo webhook -> 404', async () => {
      servicio.modo = 'apagado';
      await enviar(cuerpo, firma(cuerpo)).expect(404);
      expect(servicio.recibirWebhook).not.toHaveBeenCalled();
    });
  });
});
