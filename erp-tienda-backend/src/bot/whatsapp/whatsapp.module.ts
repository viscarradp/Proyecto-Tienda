import { Module } from '@nestjs/common';
import { BotNucleoModule } from '../nucleo/bot-nucleo.module';
import { WhatsappApi } from './whatsapp.api';
import { WhatsappController } from './whatsapp.controller';
import { WhatsappDespachador } from './whatsapp.despachador';
import { WhatsappService } from './whatsapp.service';

@Module({
  imports: [BotNucleoModule],
  controllers: [WhatsappController],
  providers: [
    {
      provide: WhatsappApi,
      useFactory: () =>
        new WhatsappApi(
          (process.env.WHATSAPP_TOKEN ?? '').trim(),
          (process.env.WHATSAPP_PHONE_NUMBER_ID ?? '').trim(),
          undefined,
          (process.env.WHATSAPP_API_VERSION ?? '').trim() || undefined,
        ),
    },
    WhatsappDespachador,
    WhatsappService,
  ],
})
export class WhatsappModule {}
