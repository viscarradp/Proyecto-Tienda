import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { iniciarEnLoopback } from './helpers/e2e-setup';

describe('AppController (e2e)', () => {
  let app: INestApplication<App>;

  // Una sola app por archivo y se cierra al final: un `beforeEach` sin cierre
  // dejaba un pool de conexiones abierto por cada prueba.
  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await iniciarEnLoopback(app);
  });

  afterAll(async () => {
    await app.close();
  });

  it('/ (GET)', () => {
    return request(app.getHttpServer())
      .get('/')
      .expect(200)
      .expect('Hello World!');
  });
});
