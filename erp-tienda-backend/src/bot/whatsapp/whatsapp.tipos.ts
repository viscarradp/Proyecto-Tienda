import { leerListaUsuarios } from '../usuarios-canal';

/** Subconjunto del payload del webhook de la WhatsApp Cloud API que usamos. */
export interface WaMedia {
  id: string;
  mime_type?: string;
  caption?: string;
}
export interface WaInteractivo {
  type?: string;
  button_reply?: { id: string; title?: string };
  list_reply?: { id: string; title?: string };
}
export interface WaMensaje {
  id: string;
  /** Número de quien escribe (wa_id), solo dígitos con código de país. */
  from: string;
  type: string;
  text?: { body: string };
  image?: WaMedia;
  document?: WaMedia;
  interactive?: WaInteractivo;
}
export interface WaValue {
  messaging_product?: string;
  metadata?: { phone_number_id?: string; display_phone_number?: string };
  messages?: WaMensaje[];
  statuses?: unknown[];
}
export interface WaPayload {
  object?: string;
  entry?: { id?: string; changes?: { field?: string; value?: WaValue }[] }[];
}

export type ModoWhatsapp = 'apagado' | 'webhook';

export const VERSION_API_POR_DEFECTO = 'v26.0';

export function leerModo(env: NodeJS.ProcessEnv = process.env): ModoWhatsapp {
  const m = (env.WHATSAPP_MODO ?? '').trim().toLowerCase();
  return m === 'webhook' ? m : 'apagado';
}

/**
 * Interpreta WHATSAPP_USUARIOS ("50370001234:admin,50377778888:maria") ->
 * número (solo dígitos, con código de país) -> nombre de usuario del ERP.
 */
export function leerUsuariosWhatsapp(
  env: NodeJS.ProcessEnv = process.env,
): Map<string, string> {
  return leerListaUsuarios(env.WHATSAPP_USUARIOS, (id) =>
    id.replace(/\D/g, ''),
  );
}
