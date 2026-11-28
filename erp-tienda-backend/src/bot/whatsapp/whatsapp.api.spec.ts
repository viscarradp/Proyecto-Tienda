import {
  ArchivoGrandeError,
  ArchivoTipoError,
  CUERPO_CORTO,
  WhatsappApi,
  recortarTexto,
} from './whatsapp.api';

const TOKEN = 'EAAG-TOKEN-SECRETO';
const PHONE_ID = '1122334455';
const MIMES = ['image/jpeg', 'image/png'] as const;

type Llamada = [string, RequestInit?];

function json(cuerpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(cuerpo), { status });
}

function crear(respuestas: Response[] = []) {
  const fetchMock = jest.fn<Promise<Response>, Llamada>();
  for (const r of respuestas) fetchMock.mockResolvedValueOnce(r);
  fetchMock.mockImplementation(() =>
    Promise.resolve(json({ messages: [{ id: 'wamid.X' }] })),
  );
  return {
    api: new WhatsappApi(TOKEN, PHONE_ID, fetchMock as unknown as typeof fetch),
    fetchMock,
  };
}

interface CuerpoWa {
  type: string;
  text: { body: string };
  interactive: {
    type: string;
    body: { text: string };
    action: {
      buttons: { type: string; reply: { id: string; title: string } }[];
      sections: { rows: { id: string; title: string }[] }[];
    };
  };
}

function cuerpoDe(
  fetchMock: jest.Mock<Promise<Response>, Llamada>,
  i: number,
): CuerpoWa {
  return JSON.parse(fetchMock.mock.calls[i][1]?.body as string) as CuerpoWa;
}

describe('recortarTexto', () => {
  it('no toca lo corto y recorta lo largo con puntos suspensivos', () => {
    expect(recortarTexto('hola', 10)).toBe('hola');
    const r = recortarTexto('a'.repeat(30), 10);
    expect(r).toHaveLength(10);
    expect(r.endsWith('…')).toBe(true);
  });
});

describe('WhatsappApi', () => {
  it('envía texto a la URL del número con Bearer y sin vista previa', async () => {
    const { api, fetchMock } = crear();
    await api.enviarTexto('50370001234', 'hola');
    expect(fetchMock.mock.calls[0][0]).toBe(
      `https://graph.facebook.com/v26.0/${PHONE_ID}/messages`,
    );
    const init = fetchMock.mock.calls[0][1]!;
    expect((init.headers as Record<string, string>).Authorization).toBe(
      `Bearer ${TOKEN}`,
    );
    expect(cuerpoDe(fetchMock, 0)).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '50370001234',
      type: 'text',
      text: { body: 'hola', preview_url: false },
    });
  });

  it('respeta la versión de la API', async () => {
    const fetchMock = jest
      .fn<Promise<Response>, Llamada>()
      .mockResolvedValue(json({}));
    const api = new WhatsappApi(
      TOKEN,
      PHONE_ID,
      fetchMock as unknown as typeof fetch,
      'v30.0',
    );
    await api.enviarTexto('1', 'x');
    expect(fetchMock.mock.calls[0][0]).toContain('/v30.0/');
  });

  it('recorta el texto a 4096 caracteres', async () => {
    const { api, fetchMock } = crear();
    await api.enviarTexto('1', 'x'.repeat(5000));
    expect(cuerpoDe(fetchMock, 0).text.body).toHaveLength(4096);
  });

  it('sin botones manda solo texto', async () => {
    const { api, fetchMock } = crear();
    await api.enviar('1', 'hola', []);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(cuerpoDe(fetchMock, 0).type).toBe('text');
  });

  it('hasta 3 botones: mensaje interactivo de botones con id = datos', async () => {
    const { api, fetchMock } = crear();
    await api.enviar('1', 'Resumen', [
      [
        { texto: 'Gaveta', datos: 'pago:GAVETA' },
        { texto: 'Bóveda', datos: 'pago:BOVEDA' },
      ],
      [{ texto: 'Quedó fiado', datos: 'pago:CREDITO' }],
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const c = cuerpoDe(fetchMock, 0);
    expect(c.type).toBe('interactive');
    expect(c.interactive.type).toBe('button');
    expect(c.interactive.body.text).toBe('Resumen');
    expect(c.interactive.action.buttons).toEqual([
      { type: 'reply', reply: { id: 'pago:GAVETA', title: 'Gaveta' } },
      { type: 'reply', reply: { id: 'pago:BOVEDA', title: 'Bóveda' } },
      { type: 'reply', reply: { id: 'pago:CREDITO', title: 'Quedó fiado' } },
    ]);
  });

  it('recorta el título del botón a 20 caracteres', async () => {
    const { api, fetchMock } = crear();
    await api.enviar('1', 'x', [
      [{ texto: 'Un título demasiado largo para WhatsApp', datos: 'a' }],
    ]);
    const titulo = cuerpoDe(fetchMock, 0).interactive.action.buttons[0].reply
      .title;
    expect(titulo.length).toBeLessThanOrEqual(20);
  });

  it('texto de más de 1024 caracteres con botones: dos mensajes (texto y luego interactivo corto)', async () => {
    const { api, fetchMock } = crear();
    const largo = 'línea\n'.repeat(300);
    await api.enviar('1', largo, [
      [{ texto: 'Sí, guardar', datos: 'guardar:abc' }],
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const primero = cuerpoDe(fetchMock, 0);
    expect(primero.type).toBe('text');
    expect(primero.text.body).toBe(largo);
    const segundo = cuerpoDe(fetchMock, 1);
    expect(segundo.type).toBe('interactive');
    expect(segundo.interactive.body.text).toBe(CUERPO_CORTO);
  });

  it('exactamente 1024 caracteres con botones sigue siendo un solo mensaje', async () => {
    const { api, fetchMock } = crear();
    await api.enviar('1', 'x'.repeat(1024), [[{ texto: 'Ok', datos: 'ok' }]]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('más de 3 botones: mensaje de lista (máximo 10 filas, título de 24)', async () => {
    const { api, fetchMock } = crear();
    const botones = Array.from({ length: 12 }, (_, i) => ({
      texto: `Opción número ${i} muy larga de verdad`,
      datos: `d:${i}`,
    }));
    await api.enviar('1', 'Elige', [botones]);
    const c = cuerpoDe(fetchMock, 0);
    expect(c.interactive.type).toBe('list');
    const filas = c.interactive.action.sections[0].rows as {
      id: string;
      title: string;
    }[];
    expect(filas).toHaveLength(10);
    expect(filas[0].id).toBe('d:0');
    expect(filas.every((f) => f.title.length <= 24)).toBe(true);
  });

  it('marca leído con indicador de escritura', async () => {
    const { api, fetchMock } = crear();
    await api.marcarLeidoEscribiendo('wamid.ABC');
    expect(cuerpoDe(fetchMock, 0)).toEqual({
      messaging_product: 'whatsapp',
      status: 'read',
      message_id: 'wamid.ABC',
      typing_indicator: { type: 'text' },
    });
  });

  it('un error de Graph se convierte en excepción sin el token', async () => {
    const fetchMock = jest
      .fn<Promise<Response>, Llamada>()
      .mockResolvedValue(
        json({ error: { code: 190, message: `Token ${TOKEN} inválido` } }, 401),
      );
    const api = new WhatsappApi(
      TOKEN,
      PHONE_ID,
      fetchMock as unknown as typeof fetch,
    );
    const err = await api.enviarTexto('1', 'x').catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('190');
    expect((err as Error).message).not.toContain(TOKEN);
  });

  it('enmascara el token si la red falla', async () => {
    const fetchMock = jest
      .fn<Promise<Response>, Llamada>()
      .mockRejectedValue(new Error(`fallo con ${TOKEN}`));
    const api = new WhatsappApi(
      TOKEN,
      PHONE_ID,
      fetchMock as unknown as typeof fetch,
    );
    const err = await api.enviarTexto('1', 'x').catch((e: Error) => e);
    expect((err as Error).message).not.toContain(TOKEN);
    expect(api.enmascarar(`a ${TOKEN} b`)).toBe('a *** b');
  });

  it('configurado exige token y phone number id', () => {
    expect(new WhatsappApi('', PHONE_ID).configurado).toBe(false);
    expect(new WhatsappApi(TOKEN, '').configurado).toBe(false);
    expect(new WhatsappApi(TOKEN, PHONE_ID).configurado).toBe(true);
  });
});

describe('WhatsappApi.descargarMedio', () => {
  const URL_MEDIO = 'https://lookaside.fbsbx.com/whatsapp/abc';

  it('pide los datos, descarga con el mismo Bearer y devuelve bytes y mime', async () => {
    const { api, fetchMock } = crear([
      json({ url: URL_MEDIO, mime_type: 'image/png', file_size: 3 }),
      new Response(Buffer.from([1, 2, 3])),
    ]);
    const r = await api.descargarMedio('MEDIA1', 5_000_000, MIMES);
    expect(r.mime).toBe('image/png');
    expect([...r.buffer]).toEqual([1, 2, 3]);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://graph.facebook.com/v26.0/MEDIA1',
    );
    expect(fetchMock.mock.calls[1][0]).toBe(URL_MEDIO);
    const h = fetchMock.mock.calls[1][1]!.headers as Record<string, string>;
    expect(h.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('rechaza por file_size sin descargar', async () => {
    const { api, fetchMock } = crear([
      json({ url: URL_MEDIO, mime_type: 'image/jpeg', file_size: 6_000_000 }),
    ]);
    await expect(
      api.descargarMedio('M', 5 * 1024 * 1024, MIMES),
    ).rejects.toBeInstanceOf(ArchivoGrandeError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rechaza un mime que no es jpeg ni png sin descargar', async () => {
    const { api, fetchMock } = crear([
      json({ url: URL_MEDIO, mime_type: 'image/webp', file_size: 10 }),
    ]);
    await expect(api.descargarMedio('M', 1000, MIMES)).rejects.toBeInstanceOf(
      ArchivoTipoError,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('corta la descarga si pasa del máximo aunque file_size mienta', async () => {
    const { api } = crear([
      json({ url: URL_MEDIO, mime_type: 'image/jpeg', file_size: 10 }),
      new Response(Buffer.alloc(2000)),
    ]);
    await expect(api.descargarMedio('M', 1000, MIMES)).rejects.toBeInstanceOf(
      ArchivoGrandeError,
    );
  });
});
