import { Injectable, Logger } from '@nestjs/common';
import {
  ClienteLlm,
  ErrorLlm,
  HerramientaLlm,
  MensajeLlm,
  OpcionesLlm,
  RespuestaChat,
} from './cliente-llm';

const URL_OPENROUTER = 'https://openrouter.ai/api/v1/chat/completions';
const TIMEOUT_MS = 60_000;
const ESTADOS_REINTENTABLES = new Set([429, 502, 503, 504]);
const ESFUERZOS_RAZONAMIENTO = new Set([
  'none',
  'minimal',
  'low',
  'medium',
  'high',
]);

interface RespuestaOpenRouter {
  choices?: {
    finish_reason?: string | null;
    message?: {
      content?: string | null;
      tool_calls?: {
        id?: string;
        function?: { name?: string; arguments?: unknown };
      }[];
    };
    error?: { message?: string };
  }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    cost?: number;
  };
  error?: { message?: string; code?: number };
}

function normalizarArgumentos(crudo: unknown): string {
  if (typeof crudo === 'string') return crudo.trim() ? crudo : '{}';
  if (crudo !== null && typeof crudo === 'object') return JSON.stringify(crudo);
  return '{}';
}

/**
 * Cliente de OpenRouter (API compatible con OpenAI) con `fetch` nativo.
 * Variables: OPENROUTER_API_KEY, OPENROUTER_MODEL, OPENROUTER_MODEL_VISION
 * (opcional; ambos deben soportar herramientas), OPENROUTER_DATA_COLLECTION
 * (default "allow"; pon "deny" si quieres restringir a proveedores sin
 * recolección) y OPENROUTER_REASONING_EFFORT (opcional: none/minimal/low/
 * medium/high para acotar pensamiento en modelos razonadores). La clave nunca
 * se escribe en logs.
 */
@Injectable()
export class OpenRouterCliente implements ClienteLlm {
  private readonly logger = new Logger(OpenRouterCliente.name);
  esperaReintentoMs = 600;

  async chat(
    mensajes: MensajeLlm[],
    herramientas: HerramientaLlm[],
    opciones: OpcionesLlm,
  ): Promise<RespuestaChat> {
    const clave = process.env.OPENROUTER_API_KEY;
    const modelo = opciones.vision
      ? process.env.OPENROUTER_MODEL_VISION || process.env.OPENROUTER_MODEL
      : process.env.OPENROUTER_MODEL;
    if (!clave || !modelo) {
      throw new ErrorLlm('Falta OPENROUTER_API_KEY u OPENROUTER_MODEL');
    }
    const recoleccion =
      process.env.OPENROUTER_DATA_COLLECTION === 'deny' ? 'deny' : 'allow';
    const esfuerzo = (process.env.OPENROUTER_REASONING_EFFORT ?? '')
      .trim()
      .toLowerCase();
    const payload: Record<string, unknown> = {
      model: modelo,
      messages: mensajes,
      temperature: 0,
      max_tokens: 4000,
      tools: herramientas,
      tool_choice: 'auto',
      provider: { data_collection: recoleccion },
    };
    if (ESFUERZOS_RAZONAMIENTO.has(esfuerzo)) {
      payload.reasoning = { effort: esfuerzo };
    }

    const { res, cuerpo } = await this.enviarConReintento(
      clave,
      modelo,
      payload,
    );
    if (!res.ok || cuerpo.error) {
      const detalle = cuerpo.error?.message ?? '';
      this.logger.warn(`OpenRouter ${res.status} (${modelo}): ${detalle}`);
      throw new ErrorLlm(`OpenRouter respondió ${res.status}`);
    }
    if (cuerpo.usage) {
      const u = cuerpo.usage;
      const costo =
        typeof u.cost === 'number' ? ` costo=$${u.cost.toFixed(5)}` : '';
      this.logger.log(
        `LLM ${modelo}: in=${u.prompt_tokens ?? '?'} out=${u.completion_tokens ?? '?'}${costo}`,
      );
    }
    const eleccion = cuerpo.choices?.[0];
    const mensaje = eleccion?.message;
    const texto = mensaje?.content?.trim() ? mensaje.content : null;
    const llamadas = (mensaje?.tool_calls ?? []).flatMap((t, i) =>
      t.function?.name
        ? [
            {
              id: t.id || `llamada_${i}`,
              nombre: t.function.name,
              argumentos: normalizarArgumentos(t.function.arguments),
            },
          ]
        : [],
    );
    if (!texto && llamadas.length === 0) {
      const motivo =
        eleccion?.error?.message ??
        (eleccion?.finish_reason
          ? `Respuesta vacía del modelo (finish_reason=${eleccion.finish_reason})`
          : 'Respuesta vacía del modelo');
      this.logger.warn(`OpenRouter vacío (${modelo}): ${motivo}`);
      throw new ErrorLlm(motivo);
    }
    return { texto, llamadas };
  }

  private async enviarConReintento(
    clave: string,
    modelo: string,
    payload: Record<string, unknown>,
  ): Promise<{ res: Response; cuerpo: RespuestaOpenRouter }> {
    const body = JSON.stringify(payload);
    for (let intento = 0; intento < 2; intento++) {
      let res: Response;
      try {
        res = await fetch(URL_OPENROUTER, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${clave}`,
            'Content-Type': 'application/json',
            'X-Title': 'Tienda ERP bot',
          },
          body,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (e) {
        throw new ErrorLlm(
          `Sin respuesta de OpenRouter: ${e instanceof Error ? e.name : 'error'}`,
        );
      }

      if (intento === 0 && ESTADOS_REINTENTABLES.has(res.status)) {
        this.logger.warn(
          `OpenRouter ${res.status} (${modelo}), reintentando en ${this.esperaReintentoMs}ms`,
        );
        if (this.esperaReintentoMs > 0) {
          await new Promise((r) => setTimeout(r, this.esperaReintentoMs));
        }
        continue;
      }

      let cuerpo: RespuestaOpenRouter;
      try {
        cuerpo = (await res.json()) as RespuestaOpenRouter;
      } catch {
        throw new ErrorLlm(`OpenRouter respondió ${res.status} sin JSON`);
      }
      return { res, cuerpo };
    }
    throw new ErrorLlm('OpenRouter no respondió tras reintento');
  }
}
