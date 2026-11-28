import { Module } from '@nestjs/common';
import { BotNucleoModule } from './nucleo/bot-nucleo.module';
import { TelegramModule } from './telegram/telegram.module';
import { WhatsappModule } from './whatsapp/whatsapp.module';

/** Chats de Telegram y WhatsApp para registrar compras (ver docs/operations/configuration.md). */
@Module({
  imports: [BotNucleoModule, TelegramModule, WhatsappModule],
})
export class BotModule {}
