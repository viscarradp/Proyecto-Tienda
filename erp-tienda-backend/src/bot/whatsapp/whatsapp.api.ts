import { Logger } from '@nestjs/common';
import type { BotonBot } from '../nucleo/contrato';
import { VERSION_API_POR_DEFECTO } from './whatsapp.tipos';

export const LIMITE_TEXTO_WHATSAPP = 4096;
export const LIMITE_CUERPO_INTERACTIVO = 1024;
export const LIMITE_TITULO_BOTON = 20;
export const LIMITE_TITULO_FILA = 24;
export const MAX_BOTONES_RESPUESTA = 3;
export const MAX_FILAS_LISTA = 10;
export const CUERPO_CORTO = 'Elige una opción:';

const TIMEOUT_MS = 15_000;
const TIMEOUT_DESCARGA_MS = 30_000;

export type FetchFn = typeof fetch;

export class WhatsappApiError extends Error {}
/** El archivo pasa del máximo permitido. */
export class ArchivoGrandeError extends WhatsappApiError {}
/** El archivo no es de un tipo que aceptamos. */
export class ArchivoTipoError extends WhatsappApiError {}

/** Corta a `max` caracteres (con "…" al final si recorta). */
export function recortarTexto(texto: string, max: number): string {
  if (texto.length <= max) return texto;
  return texto.slice(0, max - 1).trimEnd() + '…';
}

interface ErrorGraph {
  error?: { message?: string; code?: number };
}

/** Cliente mínimo de la WhatsApp Cloud API con fetch nativo. Nunca expone el token. */
export class WhatsappApi {
  private readonly logger = new Logger('WhatsApp');
  private readonly base: string;

  constructor(
    private readonly token: string,
    private readonly phoneNumberId: string,
    private readonly fetchFn: FetchFn = (input, init) => fetch(input, init),
    version = VERSION_API_POR_DEFECTO,
  ) {
    this.base = `https://graph.facebook.com/${version || VERSION_API_POR_DEFECTO}`;
  }

  get configurado(): boolean {
    return this.token.length > 0 && this.phoneNumberId.length > 0;
  }

  /** Reemplaza el token por asteriscos en cualquier texto. */
  enmascarar(texto: string): string {
    return this.token ? texto.split(this.token).join('***') : texto;
  }

  private falla(contexto: string, err: unknown): WhatsappApiError {
    const msg = err instanceof Error ? err.message : String(err);
    return new WhatsappApiError(`${contexto}: ${this.enmascarar(msg)}`);
  }

  private cabeceras(extra: Record<string, string> = {}) {
    return { Authorization: `Bearer ${this.token}`, ...extra };
  }

  /** POST JSON a Graph con timeout; devuelve el cuerpo ya interpretado. */
  private async post<T>(ruta: string, cuerpo: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.base}${ruta}`, {
        method: 'POST',
        headers: this.cabeceras({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(cuerpo),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      throw this.falla('WhatsApp no respondió', err);
    }
    return this.leer<T>(res, 'WhatsApp');
  }

  private async get<T>(ruta: string): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.base}${ruta}`, {
        headers: this.cabeceras(),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      throw this.falla('WhatsApp no respondió', err);
    }
    return this.leer<T>(res, 'WhatsApp');
  }

  private async leer<T>(res: Response, contexto: string): Promise<T> {
    let cuerpo: T & ErrorGraph;
    try {
      cuerpo = (await res.json()) as T & ErrorGraph;
    } catch (err) {
      throw this.falla(`${contexto} respondió algo ilegible`, err);
    }
    if (!res.ok) {
      throw this.falla(
        `${contexto} falló (${cuerpo?.error?.code ?? res.status})`,
        cuerpo?.error?.message ?? 'sin descripción',
      );
    }
    return cuerpo;
  }

  private enviarMensaje(cuerpo: Record<string, unknown>) {
    return this.post(`/${this.phoneNumberId}/messages`, {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      ...cuerpo,
    });
  }

  /** Texto plano (máximo 4096 caracteres: si pasa, se recorta). */
  async enviarTexto(para: string, texto: string): Promise<void> {
    await this.enviarMensaje({
      to: para,
      type: 'text',
      text: {
        body: recortarTexto(texto, LIMITE_TEXTO_WHATSAPP),
        preview_url: false,
      },
    });
  }

  /**
   * Envía la respuesta del núcleo. Con botones: hasta 3 -> mensaje interactivo
   * de botones; más -> lista (hasta 10 filas). El cuerpo de un interactivo
   * admite 1024 caracteres: si el texto es más largo, va primero como mensaje
   * normal y el interactivo lleva un cuerpo corto.
   */
  async enviar(
    para: string,
    texto: string,
    botones?: BotonBot[][],
  ): Promise<void> {
    const planos = (botones ?? []).flat();
    if (planos.length === 0) {
      await this.enviarTexto(para, texto);
      return;
    }
    let cuerpo = texto;
    if (texto.length > LIMITE_CUERPO_INTERACTIVO) {
      await this.enviarTexto(para, texto);
      cuerpo = CUERPO_CORTO;
    }
    const interactivo =
      planos.length <= MAX_BOTONES_RESPUESTA
        ? this.armarBotones(cuerpo, planos)
        : this.armarLista(cuerpo, planos);
    await this.enviarMensaje({
      to: para,
      type: 'interactive',
      interactive: interactivo,
    });
  }

  private titulo(texto: string, max: number): string {
    if (texto.length > max) {
      this.logger.warn(
        `El texto del botón «${texto}» pasa de ${max} caracteres: se recorta.`,
      );
    }
    return recortarTexto(texto, max);
  }

  private armarBotones(cuerpo: string, botones: BotonBot[]) {
    return {
      type: 'button',
      body: { text: cuerpo },
      action: {
        buttons: botones.map((b) => ({
          type: 'reply',
          reply: {
            id: b.datos,
            title: this.titulo(b.texto, LIMITE_TITULO_BOTON),
          },
        })),
      },
    };
  }

  private armarLista(cuerpo: string, botones: BotonBot[]) {
    if (botones.length > MAX_FILAS_LISTA) {
      this.logger.warn(
        `Llegaron ${botones.length} botones: la lista admite ${MAX_FILAS_LISTA}.`,
      );
    }
    return {
      type: 'list',
      body: { text: cuerpo },
      action: {
        button: 'Opciones',
        sections: [
          {
            title: 'Opciones',
            rows: botones.slice(0, MAX_FILAS_LISTA).map((b) => ({
              id: b.datos,
              title: this.titulo(b.texto, LIMITE_TITULO_FILA),
            })),
          },
        ],
      },
    };
  }

  /**
   * Marca el mensaje como leído y muestra "escribiendo…". Es de mejor
   * esfuerzo: quien llama decide qué hacer si falla.
   */
  async marcarLeidoEscribiendo(messageId: string): Promise<void> {
    await this.post(`/${this.phoneNumberId}/messages`, {
      messaging_product: 'whatsapp',
      status: 'read',
      message_id: messageId,
      typing_indicator: { type: 'text' },
    });
  }

  /**
   * Baja una imagen: primero pide los datos del medio, valida tipo y tamaño y
   * descarga de inmediato (la URL vence en 5 minutos), cortando si pasa del máximo.
   */
  async descargarMedio(
    mediaId: string,
    maxBytes: number,
    mimesPermitidos: readonly string[],
  ): Promise<{ buffer: Buffer; mime: string }> {
    const info = await this.get<{
      url?: string;
      mime_type?: string;
      file_size?: number;
    }>(`/${encodeURIComponent(mediaId)}`);
    if (!info.url) throw new WhatsappApiError('WhatsApp no dio la URL');
    if (info.file_size !== undefined && info.file_size > maxBytes) {
      throw new ArchivoGrandeError('Archivo demasiado grande');
    }
    const mime = (info.mime_type ?? '').split(';')[0].trim().toLowerCase();
    if (!mimesPermitidos.includes(mime)) {
      throw new ArchivoTipoError('Tipo de archivo no permitido');
    }
    let res: Response;
    try {
      res = await this.fetchFn(info.url, {
        headers: this.cabeceras(),
        signal: AbortSignal.timeout(TIMEOUT_DESCARGA_MS),
      });
    } catch (err) {
      throw this.falla('Descarga de archivo falló', err);
    }
    if (!res.ok) {
      throw new WhatsappApiError(`Descarga de archivo falló (${res.status})`);
    }
    const declarado = Number(res.headers.get('content-length'));
    if (Number.isFinite(declarado) && declarado > maxBytes) {
      await res.body?.cancel().catch(() => undefined);
      throw new ArchivoGrandeError('Archivo demasiado grande');
    }
    const buffer = await this.leerCortando(res, maxBytes);
    return { buffer, mime };
  }

  /** Lee el cuerpo por partes y corta en cuanto pasa de `maxBytes`. */
  private async leerCortando(res: Response, maxBytes: number): Promise<Buffer> {
    if (!res.body) {
      const todo = Buffer.from(await res.arrayBuffer());
      if (todo.length > maxBytes) {
        throw new ArchivoGrandeError('Archivo demasiado grande');
      }
      return todo;
    }
    const partes: Buffer[] = [];
    let total = 0;
    const lector = res.body.getReader();
    for (;;) {
      const { done, value } = await lector.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) {
        await lector.cancel().catch(() => undefined);
        throw new ArchivoGrandeError('Archivo demasiado grande');
      }
      partes.push(Buffer.from(value));
    }
    return Buffer.concat(partes);
  }
}
