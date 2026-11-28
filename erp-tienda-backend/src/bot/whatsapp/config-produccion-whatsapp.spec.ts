import { validarConfigProduccion } from '../../common/config-produccion';

const base = {
  NODE_ENV: 'production',
  CORS_ORIGINS: 'https://x.test',
  JWT_SECRET: 'a'.repeat(40),
};

const completa = {
  ...base,
  WHATSAPP_MODO: 'webhook',
  WHATSAPP_TOKEN: 'EAAG-token',
  WHATSAPP_PHONE_NUMBER_ID: '123456',
  WHATSAPP_APP_SECRET: 'secreto-app',
  WHATSAPP_VERIFY_TOKEN: 'x'.repeat(16),
};

describe('validarConfigProduccion + WhatsApp', () => {
  it('sin WHATSAPP_MODO o apagado no exige nada de WhatsApp', () => {
    expect(() => validarConfigProduccion(base as never)).not.toThrow();
    expect(() =>
      validarConfigProduccion({ ...base, WHATSAPP_MODO: 'apagado' } as never),
    ).not.toThrow();
  });

  it('modo webhook exige token, phone number id, app secret y verify token', () => {
    expect(() =>
      validarConfigProduccion({ ...base, WHATSAPP_MODO: 'webhook' } as never),
    ).toThrow(
      /WHATSAPP_TOKEN[\s\S]*WHATSAPP_PHONE_NUMBER_ID[\s\S]*WHATSAPP_APP_SECRET[\s\S]*WHATSAPP_VERIFY_TOKEN/,
    );
  });

  it('el verify token debe tener 16+ caracteres', () => {
    expect(() =>
      validarConfigProduccion({
        ...completa,
        WHATSAPP_VERIFY_TOKEN: 'corto',
      } as never),
    ).toThrow(/WHATSAPP_VERIFY_TOKEN/);
  });

  it('con todo completo no falla', () => {
    expect(() => validarConfigProduccion(completa as never)).not.toThrow();
  });

  it('fuera de producción no valida nada', () => {
    expect(() =>
      validarConfigProduccion({
        NODE_ENV: 'development',
        WHATSAPP_MODO: 'webhook',
      } as never),
    ).not.toThrow();
  });
});
