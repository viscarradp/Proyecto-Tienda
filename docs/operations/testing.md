# Testing

## Qué existe

- **Tests unitarios** (`erp-tienda-backend/src/**/*.spec.ts`): lógica pura sin base de datos — zona horaria del negocio,
  validación de configuración de producción y `TRUST_PROXY`, filtro de excepciones de Prisma, deuda de
  stock, bot de Telegram, entre otros.
- **Tests e2e** (`erp-tienda-backend/test/*.e2e-spec.ts`): levantan la app real de Nest contra un
  Postgres real y cubren las invariantes del negocio — motor FIFO y sobreventa concurrente, turnos de caja, apertura con
  diferencia y origen, política "registrar y avisar", bóveda y arqueo, estado de resultados y patrimonio, devoluciones y
  anulación, venta por monto y sin stock (mostrador flexible), idempotencia, contingencia, permisos y trazabilidad (D-06),
  deudas con proveedores y abonos, paginación, zona horaria de los reportes, `/salud`. Alcance y por qué se prioriza la
  concurrencia: [`../decisions/0009-testing-docker-ci.md`](../decisions/0009-testing-docker-ci.md).
- **Frontend**: sin tests automáticos todavía (lint + build en CI; los lotes de interfaz se verifican en el navegador).

## Cómo correr los tests e2e localmente

Requieren un Postgres corriendo. `docker-compose.yml` (raíz del repo) lo provee:

```bash
docker compose up -d postgres
cd erp-tienda-backend
npm run test:e2e
```

No hace falta ningún archivo `.env`: `test/global-setup.js` define valores por defecto (`DATABASE_URL`, `JWT_SECRET`,
`INITIAL_ADMIN_PASSWORD`) que coinciden con las credenciales de `docker-compose.yml`. Si ya tienes esas variables en tu
entorno, se respetan tal cual (`??=`, no las sobreescribe).

⚠️ **`npm run test:e2e` borra y recrea el schema de la base apuntada por `DATABASE_URL`**
(`prisma db push --force-reset`) antes de correr, para que los tests sean deterministas. **Nunca la apuntes a una base con
datos reales.** El valor por defecto es `erp_tienda_dev`, la misma base que usa el desarrollo con Docker: si tienes datos de
prueba que quieres conservar ahí, **usa una base propia para los tests**:

```bash
# Crea una base solo para los e2e en el mismo Postgres de docker-compose…
docker compose exec postgres createdb -U postgres erp_tienda_e2e
# …y apúntala (Git Bash / macOS / Linux):
export DATABASE_URL="postgresql://postgres:postgres@localhost:5432/erp_tienda_e2e"
npm run test:e2e
```

(En PowerShell: `$env:DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/erp_tienda_e2e"`.)

### Por qué las e2e eran inestables y qué las mantiene estables

En noviembre de 2026 la suite fallaba al azar (1–3 pruebas distintas por corrida, también en `master`, y a veces una
suite colgada). Eran **tres causas independientes**; las tres están corregidas y esta sección dice cómo no reintroducirlas.
Con las tres corregidas, 10 corridas completas seguidas pasaron en verde (6 con el orden de las suites barajado, 3 con
`npm run test:e2e` y 1 con 15 conexiones ajenas abiertas en el mismo servidor); con solo el arreglo del pool fallaban o se colgaban 4 de cada 6.

1. **Fuga de conexiones** (`Too many database connections opened: sorry, too many clients already`). Cada archivo levanta
   su propia app de Nest, con su propio pool (`DB_POOL_MAX`, por defecto 5), y con `--runInBand` los 30 archivos corren
   uno tras otro en el mismo proceso. `PrismaService` le pasa a `@prisma/adapter-pg` un `Pool` ya creado, y en 7.x
   `$disconnect()` **no** cierra un pool externo salvo con `disposeExternalPool: true`: cada `app.close()` dejaba sus
   conexiones abiertas hasta los 30 s de `idleTimeoutMillis`, y la corrida completa (≈ 20 s) llegaba a **~90 conexiones**
   de las 100 de `max_connections`. Cualquier otro consumidor del mismo servidor (servidor de desarrollo, otra rama, la
   e2e de otra sesión) la pasaba del límite. Ahora `PrismaService` usa `disposeExternalPool: true` y el pico es de ~11.
   Reglas: toda app se crea en `beforeAll` (no `beforeEach`) y se cierra con `await app.close()` en `afterAll`.
   Si vuelves a ver el error, mide con
   `docker exec tienda_postgres psql -U postgres -c "select datname, count(*) from pg_stat_activity group by 1"`.

2. **Las peticiones de supertest caían en otro programa** (404/405/401/403/400 inesperados, cuerpos que no eran los
   esperados, suites colgadas). Si la app no está escuchando, supertest hace `app.listen(0)` en cada petición, que enlaza
   en `::`, y luego se conecta a `127.0.0.1:<puerto>`. En macOS un listener en `::` **convive** con otro programa que ya
   escuche en `127.0.0.1` en ese puerto (WebStorm, VS Code, OrbStack, Claude… abren muchos puertos efímeros, y macOS los
   reparte en secuencia), y la petición llegaba al programa ajeno. Medido: el 59628 de dos colgadas distintas era el
   servidor integrado de WebStorm. Regla: **crea las apps de prueba con `createTestApp()`** o, si armas la tuya
   (`Test.createTestingModule(...).overrideProvider(...)`), arráncala con `iniciarEnLoopback(app)`, ambas en
   `test/helpers/e2e-setup.ts`; nunca `app.init()` a secas si luego usas `request(app.getHttpServer())`. (El mismo
   riesgo existe en cualquier spec unitario que use supertest sobre una app sin `listen`; hoy solo
   `src/bot/whatsapp/whatsapp.controller.spec.ts`.)

3. **Suites acopladas por el estado de la base.** Todos los archivos comparten una base y Jest ordena los archivos según
   los resultados y duraciones de la corrida anterior (primero los que fallaron, luego los más lentos), así que el orden
   **cambia entre corridas**. Varias suites dependen de lo que dejan otras: `boveda` calcula montos sobre el saldo global
   de la bóveda y da 400 si `politica-fondos` la dejó en negativo (que "registrar y avisar" permite a propósito).
   `createTestApp()` ahora vacía todas las tablas (`limpiarBaseDeDatos()`, solo con `NODE_ENV=test`) antes de levantar la
   app, así cada archivo arranca desde una base vacía y el orden no importa. Si armas la app a mano y tu suite escribe
   datos, llama a `limpiarBaseDeDatos()` antes de compilar el módulo.

Una sola corrida e2e por base a la vez (`global-setup` y `limpiarBaseDeDatos()` vacían la base): usa una base por corrida
(`erp_tienda_<algo>`).

### Si lo corre un agente de IA (Prisma 7)

Prisma 7 **bloquea `db push --force-reset` cuando detecta que lo orquesta un agente de IA** y exige que el usuario lo
confirme explícitamente (acepta el consentimiento mediante la variable de entorno que el propio mensaje de Prisma indica,
`PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION`). Es una barrera correcta: la persona responsable debe revisar primero que
`DATABASE_URL` apunte a la base desechable de pruebas y dar el consentimiento ella misma. Un agente **le pide el
consentimiento al usuario**; nunca lo inventa ni define `PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION` por su cuenta (más
contexto en [ADR 0009](../decisions/0009-testing-docker-ci.md)).

## Cómo correr los tests unitarios

```bash
cd erp-tienda-backend
npm run test
```

No requieren base de datos.

## Lint y build

```bash
cd erp-tienda-backend  && npm run lint:check && npx nest build
cd erp-tienda-frontend && npm run lint && npm run build
```

`lint` del backend corre con `--fix`; `lint:check` es la versión que usa CI (falla si hay algo por corregir).

## CI

`.github/workflows/ci.yml` corre automáticamente en cada push y en cada PR a `master`: lint + build + tests unitarios + tests
e2e (backend, con un Postgres de servicio propio de GitHub Actions) y lint + build (frontend). El respaldo nocturno es otro
workflow aparte (`respaldo.yml`, ver [`respaldos.md`](respaldos.md)). Detalle de las decisiones de diseño del CI en
[`../decisions/0009-testing-docker-ci.md`](../decisions/0009-testing-docker-ci.md).
