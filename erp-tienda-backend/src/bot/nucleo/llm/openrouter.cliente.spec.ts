import { ErrorLlm, HerramientaLlm } from './cliente-llm';
import { OpenRouterCliente } from './openrouter.cliente';

const herramientas: HerramientaLlm[] = [
  {
    type: 'function',
    function: {
      name: 'listar_categorias',
      description: 'x',
      parameters: { type: 'object', properties: {} },
    },
  },
];

describe('OpenRouterCliente.chat', () => {
  const original = { ...process.env };
  let fetchMock: jest.Mock;

  beforeEach(() => {
    process.env.OPENROUTER_API_KEY = 'sk-or-prueba';
    process.env.OPENROUTER_MODEL = 'modelo/texto';
    process.env.OPENROUTER_MODEL_VISION = 'modelo/vision';
    fetchMock = jest.fn();
    global.fetch = fetchMock as never;
  });
  afterEach(() => {
    process.env = { ...original };
  });

  const responde = (cuerpo: unknown, ok = true, status = 200) =>
    fetchMock.mockResolvedValue({
      ok,
      status,
      json: () => Promise.resolve(cuerpo),
    });
  const cuerpoEnviado = () =>
    JSON.parse(
      (fetchMock.mock.calls[0] as [string, { body: string }])[1].body,
    ) as Record<string, unknown>;

  it('manda tools con tool_choice auto, data_collection allow por defecto y sin response_format', async () => {
    responde({ choices: [{ message: { content: 'hola' } }] });
    const r = await new OpenRouterCliente().chat(
      [{ role: 'user', content: 'hola' }],
      herramientas,
      {},
    );
    expect(r).toEqual({ texto: 'hola', llamadas: [] });
    const body = cuerpoEnviado();
    expect(body.tools).toEqual(herramientas);
    expect(body.tool_choice).toBe('auto');
    expect(body.response_format).toBeUndefined();
    expect(body.model).toBe('modelo/texto');
    expect(body.provider).toEqual({ data_collection: 'allow' });
    expect(body.reasoning).toBeUndefined();
  });

  it('respeta OPENROUTER_DATA_COLLECTION=deny y OPENROUTER_REASONING_EFFORT', async () => {
    process.env.OPENROUTER_DATA_COLLECTION = 'deny';
    process.env.OPENROUTER_REASONING_EFFORT = 'low';
    responde({ choices: [{ message: { content: 'ok' } }] });
    await new OpenRouterCliente().chat(
      [{ role: 'user', content: 'hola' }],
      herramientas,
      {},
    );
    const body = cuerpoEnviado();
    expect(body.provider).toEqual({ data_collection: 'deny' });
    expect(body.reasoning).toEqual({ effort: 'low' });
  });

  it('reintenta una vez ante 503 transitorio y normaliza argumentos en objeto', async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        json: () => Promise.resolve({ error: { message: 'temporal' } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'c1',
                      type: 'function',
                      function: {
                        name: 'buscar_productos',
                        arguments: { texto: 'coca' },
                      },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.0005 },
          }),
      });
    const cliente = new OpenRouterCliente();
    cliente.esperaReintentoMs = 0;
    const r = await cliente.chat([], herramientas, {});
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(r.llamadas).toEqual([
      {
        id: 'c1',
        nombre: 'buscar_productos',
        argumentos: '{"texto":"coca"}',
      },
    ]);
  });

  it('con imagen usa el modelo de visión', async () => {
    responde({ choices: [{ message: { content: 'ok' } }] });
    await new OpenRouterCliente().chat(
      [{ role: 'user', content: 'x' }],
      herramientas,
      { vision: true },
    );
    expect(cuerpoEnviado().model).toBe('modelo/vision');
  });

  it('devuelve las tool_calls (id, nombre, argumentos crudos)', async () => {
    responde({
      choices: [
        {
          message: {
            content: null,
            tool_calls: [
              {
                id: 'c1',
                type: 'function',
                function: { name: 'listar_categorias', arguments: '{}' },
              },
            ],
          },
        },
      ],
    });
    const r = await new OpenRouterCliente().chat([], herramientas, {});
    expect(r.texto).toBeNull();
    expect(r.llamadas).toEqual([
      { id: 'c1', nombre: 'listar_categorias', argumentos: '{}' },
    ]);
  });

  it('acepta mensajes assistant con tool_calls y mensajes tool', async () => {
    responde({ choices: [{ message: { content: 'listo' } }] });
    await new OpenRouterCliente().chat(
      [
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'c1',
              type: 'function',
              function: { name: 'listar_categorias', arguments: '{}' },
            },
          ],
        },
        { role: 'tool', tool_call_id: 'c1', content: '[]' },
      ],
      herramientas,
      {},
    );
    const mensajes = cuerpoEnviado().messages as { role: string }[];
    expect(mensajes.map((m) => m.role)).toEqual(['assistant', 'tool']);
  });

  it('respuesta vacía, error HTTP y falta de clave dan ErrorLlm', async () => {
    const cliente = new OpenRouterCliente();
    cliente.esperaReintentoMs = 0;
    responde({ choices: [{ message: { content: '  ' } }] });
    await expect(cliente.chat([], herramientas, {})).rejects.toBeInstanceOf(
      ErrorLlm,
    );

    responde({ error: { message: 'cuota' } }, false, 429);
    await expect(cliente.chat([], herramientas, {})).rejects.toBeInstanceOf(
      ErrorLlm,
    );

    delete process.env.OPENROUTER_API_KEY;
    await expect(cliente.chat([], herramientas, {})).rejects.toBeInstanceOf(
      ErrorLlm,
    );
  });
});
