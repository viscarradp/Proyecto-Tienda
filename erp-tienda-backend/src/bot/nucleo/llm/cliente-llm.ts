export type ParteLlm =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

/** Una llamada a herramienta ya dentro de un mensaje `assistant` (formato OpenAI). */
export interface LlamadaEnMensaje {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export type MensajeLlm =
  | { role: 'system' | 'user'; content: string | ParteLlm[] }
  | {
      role: 'assistant';
      content: string | null;
      tool_calls?: LlamadaEnMensaje[];
    }
  | { role: 'tool'; tool_call_id: string; content: string };

/** Herramienta que el modelo puede pedir (formato OpenAI). */
export interface HerramientaLlm {
  type: 'function';
  function: {
    name: string;
    description: string;
    /** JSON Schema de los argumentos. */
    parameters: Record<string, unknown>;
  };
}

/** Lo que el modelo pidió ejecutar. `argumentos` es el JSON crudo (sin validar). */
export interface LlamadaHerramienta {
  id: string;
  nombre: string;
  argumentos: string;
}

export interface RespuestaChat {
  /** Texto de la respuesta (puede venir vacío si solo pidió herramientas). */
  texto: string | null;
  llamadas: LlamadaHerramienta[];
}

export interface OpcionesLlm {
  /** true si algún mensaje lleva imagen (usa el modelo de visión). */
  vision?: boolean;
}

/** Falla del proveedor de IA (red, cuota, modelo, respuesta vacía). */
export class ErrorLlm extends Error {}

/**
 * El modelo conversa y puede CONSULTAR con herramientas de lectura y PROPONER;
 * nunca escribe en la base ni decide guardar (eso lo hace el botón de la dueña).
 * Una llamada de chat con `tools` (`tool_choice: 'auto'`, sin `response_format`):
 * devuelve el texto y las llamadas a herramientas que pidió.
 */
export interface ClienteLlm {
  chat(
    mensajes: MensajeLlm[],
    herramientas: HerramientaLlm[],
    opciones: OpcionesLlm,
  ): Promise<RespuestaChat>;
}

export const CLIENTE_LLM = 'CLIENTE_LLM';
