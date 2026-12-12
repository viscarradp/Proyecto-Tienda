import { esPedidoDeMenu, respuestaMenu } from './menu';

describe('esPedidoDeMenu', () => {
  it.each([
    '',
    'menú',
    'MENU',
    'Menú!',
    'inicio',
    '/start',
    '/start@TiendaBot',
    '/menu',
  ])('«%s» da el menú al instante', (texto) => {
    expect(esPedidoDeMenu(texto)).toBe(true);
  });

  it.each([
    'hola',
    'Buenos días',
    'ayuda',
    '/ayuda',
    'gracias',
    'no sé qué poner',
    'Compré 2 cajas de coca',
    'quiero ver el menú del día',
    '/cancelar',
  ])('«%s» lo atiende el agente', (texto) => {
    expect(esPedidoDeMenu(texto)).toBe(false);
  });
});

describe('respuestaMenu', () => {
  it('sin nada en curso: Registrar compra · Agregar producto · Ayuda', () => {
    const r = respuestaMenu(null);
    expect(r.texto).toContain('Hola 👋 ¿Qué quieres hacer hoy?');
    expect(r.botones?.flat().map((b) => b.datos)).toEqual([
      'menu:compra',
      'menu:producto',
      'menu:ayuda',
    ]);
  });

  it.each(['compra', 'producto'] as const)(
    'con %s en curso, el primer botón sigue con eso',
    (modo) => {
      const botones = respuestaMenu(modo).botones!.flat();
      expect(botones[0].datos).toBe('menu:seguir');
      expect(botones).toHaveLength(3);
      for (const b of botones) expect(b.texto.length).toBeLessThanOrEqual(20);
    },
  );
});
