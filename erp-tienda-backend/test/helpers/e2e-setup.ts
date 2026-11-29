import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import request from 'supertest';
import { AppModule } from '../../src/app.module';

interface LoginResponseBody {
  access_token: string;
}

interface CajaTurnoResponseBody {
  id: number;
  estado: string;
  efectivo_esperado: string | number | null;
}

/**
 * Vacía todas las tablas del schema `public` (y reinicia los ids). Cada archivo
 * e2e lo corre antes de levantar su app, así arranca desde una base vacía sin
 * importar qué suites corrieron antes.
 *
 * Por qué hace falta: todos los archivos comparten UNA base y Jest decide el
 * orden de los archivos según los resultados y duraciones de la corrida
 * anterior (primero los que fallaron, luego los más lentos), así que el orden
 * cambia entre corridas. Varias suites dependen de estado global que dejan
 * otras — el saldo de la bóveda, los "top" de productos más vendidos, los
 * turnos — y fallaban solo según el orden (p. ej. `boveda` da 400 si una suite
 * anterior dejó la bóveda en negativo, algo que la política "registrar y
 * avisar" permite a propósito).
 *
 * El admin inicial se vuelve a sembrar solo al arrancar la app
 * (UsuariosService.onModuleInit), por eso esto va ANTES de crearla.
 * Es destructivo: solo corre con NODE_ENV=test (global-setup ya lo fija y ya
 * borra esta misma base con `db push --force-reset`).
 */
export async function limpiarBaseDeDatos(): Promise<void> {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error(
      'limpiarBaseDeDatos solo corre con NODE_ENV=test (vacía todas las tablas).',
    );
  }
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query(`
      DO $$
      DECLARE tablas text;
      BEGIN
        SELECT string_agg(format('%I.%I', schemaname, tablename), ', ')
          INTO tablas
          FROM pg_tables
         WHERE schemaname = 'public';
        IF tablas IS NOT NULL THEN
          EXECUTE 'TRUNCATE TABLE ' || tablas || ' RESTART IDENTITY CASCADE';
        END IF;
      END $$;
    `);
  } finally {
    await client.end();
  }
}

/**
 * Inicializa la app y la deja escuchando en 127.0.0.1 con un puerto efímero.
 * Úsalo en lugar de `app.init()` en todo e2e que vaya a pedir cosas con
 * `request(app.getHttpServer())`.
 *
 * Por qué no basta `app.init()`: sin un servidor ya escuchando, supertest hace
 * `app.listen(0)` en CADA petición, que enlaza en `::` (todas las interfaces).
 * En macOS un listener en `::` puede convivir con otro programa que escucha en
 * `127.0.0.1` en ese mismo puerto (WebStorm, VS Code, OrbStack… abren muchos
 * puertos efímeros), y supertest se conecta a `127.0.0.1:<puerto>`: la
 * petición cae en el programa ajeno y devuelve 404/405/401/403 inesperados,
 * cuerpos que no son los esperados o se queda colgada. Enlazando en
 * 127.0.0.1 de forma explícita el sistema nunca nos da un puerto ocupado
 * en esa dirección, y además ya no se abre ni se cierra un servidor por
 * petición.
 */
export async function iniciarEnLoopback(app: INestApplication): Promise<void> {
  await app.listen(0, '127.0.0.1');
}

/**
 * Arranca una instancia real de Nest (mismos guards/filtros globales que en
 * producción, vía los providers de AppModule) para pruebas e2e. Solo el
 * ValidationPipe se re-aplica a mano, porque en main.ts se registra
 * imperativamente (app.useGlobalPipes) y no como provider — por eso no se
 * hereda automáticamente al crear el TestingModule.
 */
export async function createTestApp(): Promise<INestApplication> {
  await limpiarBaseDeDatos();
  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = moduleFixture.createNestApplication();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  await iniciarEnLoopback(app);
  return app;
}

/** Login contra el admin sembrado por INITIAL_ADMIN_PASSWORD (ver usuarios.service.ts). */
export async function loginAsAdmin(app: INestApplication): Promise<string> {
  const res = await request(app.getHttpServer())
    .post('/auth/login')
    .send({ nombre: 'admin', password: process.env.INITIAL_ADMIN_PASSWORD });

  if (res.status !== 200) {
    throw new Error(
      `Login de prueba falló: HTTP ${res.status} ${JSON.stringify(res.body)}`,
    );
  }
  return (res.body as LoginResponseBody).access_token;
}

/**
 * Cierra cualquier turno que haya quedado abierto de un archivo de test
 * anterior. Jest no garantiza el orden entre archivos aunque corran con
 * --runInBand contra la misma BD; esto hace que cada archivo sea
 * independiente del orden real de ejecución.
 */
export async function ensureNoOpenShift(
  app: INestApplication,
  token: string,
): Promise<void> {
  const activa = await request(app.getHttpServer())
    .get('/cajas-turnos/activa')
    .set('Authorization', `Bearer ${token}`);

  if (activa.status === 200) {
    const turno = activa.body as CajaTurnoResponseBody;
    // efectivo_esperado llega como string (Prisma serializa Decimal así) —
    // el DTO exige un number real (@IsNumber, sin @Type de conversión).
    const cierre = await request(app.getHttpServer())
      .patch(`/cajas-turnos/${turno.id}/cerrar`)
      .set('Authorization', `Bearer ${token}`)
      .send({ efectivo_declarado: Number(turno.efectivo_esperado ?? 0) });

    if (cierre.status !== 200) {
      throw new Error(
        `ensureNoOpenShift: no se pudo cerrar el turno ${turno.id} — ` +
          `HTTP ${cierre.status} ${JSON.stringify(cierre.body)}`,
      );
    }
  }
}
