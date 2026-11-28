import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { WhatsappDespachador } from './whatsapp.despachador';
import { leerModo, type ModoWhatsapp, type WaPayload } from './whatsapp.tipos';

/** Variables que el modo webhook necesita (solo se nombran, nunca se imprimen). */
const VARIABLES_OBLIGATORIAS = [
  'WHATSAPP_TOKEN',
  'WHATSAPP_PHONE_NUMBER_ID',
  'WHATSAPP_APP_SECRET',
  'WHATSAPP_VERIFY_TOKEN',
] as const;

/** Decide si el bot de WhatsApp está encendido según WHATSAPP_MODO y su configuración. */
@Injectable()
export class WhatsappService implements OnModuleInit {
  private readonly logger = new Logger('WhatsApp');
  modo: ModoWhatsapp = 'apagado';

  constructor(private readonly despachador: WhatsappDespachador) {}

  onModuleInit() {
    this.modo = leerModo();
    if (this.modo === 'apagado') return;
    const faltan = VARIABLES_OBLIGATORIAS.filter(
      (v) => !(process.env[v] ?? '').trim(),
    );
    if (faltan.length > 0) {
      this.logger.warn(
        `WHATSAPP_MODO está activo pero falta ${faltan.join(', ')}: el bot queda apagado.`,
      );
      this.modo = 'apagado';
      return;
    }
    this.logger.log('Bot de WhatsApp escuchando (webhook).');
  }

  /** Entrada del webhook: responde ya; el proceso sigue aparte. */
  recibirWebhook(payload: WaPayload) {
    void this.despachador.procesar(payload);
  }
}
