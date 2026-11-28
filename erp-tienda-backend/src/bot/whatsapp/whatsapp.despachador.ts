import { Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  BOT_NUCLEO,
  type BotNucleo,
  type EntradaBot,
  type RespuestaBot,
} from '../nucleo/contrato';
import {
  ArchivoGrandeError,
  ArchivoTipoError,
  WhatsappApi,
} from './whatsapp.api';
import {
  leerUsuariosWhatsapp,
  type WaMensaje,
  type WaPayload,
} from './whatsapp.tipos';

export const MAX_BYTES_IMAGEN = 5 * 1024 * 1024;
const MIMES_IMAGEN = ['image/jpeg', 'image/png'] as const;

/** Cuántos ids de mensaje se recuerdan para descartar reenvíos de Meta. */
export const MAX_IDS_VISTOS = 1000;
export const VIDA_IDS_VISTOS_MS = 60 * 60 * 1000;
const RENOVAR_ESCRIBIENDO_MS = 20_000;

export const MSG_NO_ENTIENDO = 'Por ahora entiendo texto y fotos de facturas.';
export const MSG_NO_ADMIN = 'Las compras las registra la dueña.';
export const MSG_ERROR = 'Algo falló, intenta de nuevo';
export const MSG_IMAGEN_GRANDE =
  'La foto es muy pesada (máximo 5 MB). Mándala de nuevo más liviana.';
export const MSG_IMAGEN_FALLO = 'No pude bajar la foto, intenta de nuevo.';

export const mensajeNoAutorizado = (numero: string) =>
  `Hola. Todavía no estás autorizado. Tu número de WhatsApp es ${numero}; pásaselo a quien administra el sistema.`;

/** Prefijo del chat en `bot_conversaciones`, para no chocar con los de Telegram. */
export const chatIdWhatsapp = (waId: string) => `wa:${waId}`;

/**
 * Decide quién puede usar el bot y traduce cada mensaje de WhatsApp a una
 * llamada al núcleo. Procesa en orden, uno a la vez, por chat. Descarta los
 * mensajes repetidos (Meta reenvía si no recibe el 200 a tiempo); los ids se
 * recuerdan en memoria, lo que basta con una sola instancia del servidor.
 */
@Injectable()
export class WhatsappDespachador {
  private readonly logger = new Logger('WhatsApp');
  private readonly colas = new Map<string, Promise<void>>();
  /** wamid -> momento en que se vio. Map conserva el orden de inserción. */
  private readonly vistos = new Map<string, number>();

  constructor(
    private readonly api: WhatsappApi,
    private readonly prisma: PrismaService,
    @Inject(BOT_NUCLEO) private readonly nucleo: BotNucleo,
  ) {}

  /** Encola cada mensaje del payload en la cola de su chat. La promesa nunca rechaza. */
  async procesar(payload: WaPayload): Promise<void> {
    const pendientes: Promise<void>[] = [];
    const phoneNumberId = (process.env.WHATSAPP_PHONE_NUMBER_ID ?? '').trim();
    for (const entry of payload?.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const value = change.value;
        if (!value?.messages?.length) continue; // statuses y otros: se ignoran
        const destino = value.metadata?.phone_number_id;
        if (destino !== undefined && destino !== phoneNumberId) continue;
        for (const msg of value.messages) {
          if (!msg?.id || !msg.from || this.yaVisto(msg.id)) continue;
          pendientes.push(this.encolar(msg));
        }
      }
    }
    await Promise.all(pendientes);
  }

  /** true si el mensaje ya se procesó (y si no, lo recuerda). */
  private yaVisto(id: string): boolean {
    const ahora = Date.now();
    for (const [clave, momento] of this.vistos) {
      if (ahora - momento <= VIDA_IDS_VISTOS_MS) break;
      this.vistos.delete(clave);
    }
    if (this.vistos.has(id)) return true;
    this.vistos.set(id, ahora);
    while (this.vistos.size > MAX_IDS_VISTOS) {
      const masViejo = this.vistos.keys().next().value as string;
      this.vistos.delete(masViejo);
    }
    return false;
  }

  private encolar(msg: WaMensaje): Promise<void> {
    const clave = chatIdWhatsapp(msg.from);
    const anterior = this.colas.get(clave) ?? Promise.resolve();
    const actual = anterior.then(() => this.manejar(msg));
    this.colas.set(clave, actual);
    void actual.then(() => {
      if (this.colas.get(clave) === actual) this.colas.delete(clave);
    });
    return actual;
  }

  private async manejar(msg: WaMensaje): Promise<void> {
    try {
      await this.manejarMensaje(msg);
    } catch (err) {
      this.registrarError('Fallo al procesar un mensaje', err);
      try {
        await this.api.enviarTexto(msg.from, MSG_ERROR);
      } catch (err2) {
        this.registrarError('No se pudo avisar del fallo', err2);
      }
    }
  }

  /** Devuelve el id del usuario ADMIN activo, o el texto con que rechazarlo. */
  private async autorizar(
    numero: string,
  ): Promise<{ usuarioId: number } | { rechazo: string }> {
    const nombre = leerUsuariosWhatsapp().get(numero);
    if (!nombre) return { rechazo: mensajeNoAutorizado(numero) };
    const usuario = await this.prisma.usuarios.findUnique({
      where: { nombre },
      select: { id: true, rol: true, activo: true },
    });
    if (!usuario || !usuario.activo) {
      return { rechazo: mensajeNoAutorizado(numero) };
    }
    if (usuario.rol !== 'ADMIN') return { rechazo: MSG_NO_ADMIN };
    return { usuarioId: usuario.id };
  }

  private async manejarMensaje(msg: WaMensaje) {
    // Una reacción (p. ej. 👍 a una respuesta del bot) no pide nada: se ignora
    // antes de autorizar, para que tampoco dispare el aviso de no autorizado.
    if (msg.type === 'reaction') return;
    const numero = msg.from;
    const chatId = chatIdWhatsapp(numero);
    const auth = await this.autorizar(numero);
    if ('rechazo' in auth) {
      await this.api.enviarTexto(numero, auth.rechazo);
      return;
    }
    const { usuarioId } = auth;

    switch (msg.type) {
      case 'text': {
        await this.consultarNucleo(msg, {
          chatId,
          usuarioId,
          texto: msg.text?.body ?? '',
        });
        return;
      }
      case 'image':
      case 'document': {
        const medio = msg.type === 'image' ? msg.image : msg.document;
        if (
          !medio?.id ||
          (msg.type === 'document' &&
            !MIMES_IMAGEN.includes(
              (medio.mime_type ?? '') as (typeof MIMES_IMAGEN)[number],
            ))
        ) {
          await this.api.enviarTexto(numero, MSG_NO_ENTIENDO);
          return;
        }
        await this.manejarImagen(msg, medio.id, medio.caption, usuarioId);
        return;
      }
      case 'interactive': {
        const datos =
          msg.interactive?.button_reply?.id ?? msg.interactive?.list_reply?.id;
        if (!datos) {
          await this.api.enviarTexto(numero, MSG_NO_ENTIENDO);
          return;
        }
        await this.conEscribiendo(msg, async () => {
          const r = await this.nucleo.recibirAccion({
            chatId,
            usuarioId,
            datos,
          });
          await this.responder(numero, r);
        });
        return;
      }
      default:
        await this.api.enviarTexto(numero, MSG_NO_ENTIENDO);
    }
  }

  private async manejarImagen(
    msg: WaMensaje,
    mediaId: string,
    caption: string | undefined,
    usuarioId: number,
  ) {
    let archivo: { buffer: Buffer; mime: string };
    try {
      archivo = await this.api.descargarMedio(
        mediaId,
        MAX_BYTES_IMAGEN,
        MIMES_IMAGEN,
      );
    } catch (err) {
      if (err instanceof ArchivoGrandeError) {
        await this.api.enviarTexto(msg.from, MSG_IMAGEN_GRANDE);
        return;
      }
      if (err instanceof ArchivoTipoError) {
        await this.api.enviarTexto(msg.from, MSG_NO_ENTIENDO);
        return;
      }
      this.registrarError('No se pudo descargar la imagen', err);
      await this.api.enviarTexto(msg.from, MSG_IMAGEN_FALLO);
      return;
    }
    await this.consultarNucleo(msg, {
      chatId: chatIdWhatsapp(msg.from),
      usuarioId,
      imagen: { base64: archivo.buffer.toString('base64'), mime: archivo.mime },
      texto: caption,
    });
  }

  private async consultarNucleo(msg: WaMensaje, entrada: EntradaBot) {
    await this.conEscribiendo(msg, async () => {
      const r = await this.nucleo.recibirMensaje(entrada);
      await this.responder(msg.from, r);
    });
  }

  private responder(numero: string, r: RespuestaBot) {
    return this.api.enviar(numero, r.texto, r.botones);
  }

  /** Marca leído con "escribiendo…" mientras corre la tarea (se renueva cada 20 s). */
  private async conEscribiendo(msg: WaMensaje, tarea: () => Promise<void>) {
    const avisar = () => {
      this.api.marcarLeidoEscribiendo(msg.id).catch((err) => {
        this.registrarError('No se pudo mostrar "escribiendo"', err);
      });
    };
    avisar();
    const timer = setInterval(avisar, RENOVAR_ESCRIBIENDO_MS);
    timer.unref();
    try {
      await tarea();
    } finally {
      clearInterval(timer);
    }
  }

  /** Registra solo el mensaje del error (sin token ni contenido del chat). */
  private registrarError(contexto: string, err: unknown) {
    const msg = err instanceof Error ? err.message : 'error desconocido';
    this.logger.error(`${contexto}: ${this.api.enmascarar(msg)}`);
  }
}
