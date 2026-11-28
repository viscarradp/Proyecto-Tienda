import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Headers,
  HttpCode,
  NotFoundException,
  Post,
  Query,
  Req,
  type RawBodyRequest,
  UnauthorizedException,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import type { Request } from 'express';
import { Public } from '../../auth/decorators/public.decorator';
import { WhatsappService } from './whatsapp.service';
import type { WaPayload } from './whatsapp.tipos';

function igual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

/** Firma que Meta pone en X-Hub-Signature-256: "sha256=" + HMAC-SHA256 del cuerpo crudo. */
export function firmaMeta(cuerpoCrudo: Buffer, secreto: string): string {
  return `sha256=${createHmac('sha256', secreto).update(cuerpoCrudo).digest('hex')}`;
}

@Controller('whatsapp')
export class WhatsappController {
  constructor(private readonly servicio: WhatsappService) {}

  /** Verificación de Meta al configurar el webhook: devuelve el reto si el token coincide. */
  @Public()
  @SkipThrottle()
  @Get('webhook')
  @HttpCode(200)
  @Header('Content-Type', 'text/plain')
  verificar(
    @Query('hub.mode') modo: string | undefined,
    @Query('hub.verify_token') token: string | undefined,
    @Query('hub.challenge') reto: string | undefined,
  ): string {
    if (this.servicio.modo !== 'webhook') throw new NotFoundException();
    const esperado = process.env.WHATSAPP_VERIFY_TOKEN ?? '';
    if (
      modo !== 'subscribe' ||
      !esperado ||
      typeof token !== 'string' ||
      !igual(token, esperado) ||
      typeof reto !== 'string'
    ) {
      throw new ForbiddenException();
    }
    return reto;
  }

  /** Webhook de WhatsApp: público, protegido por la firma HMAC del cuerpo. */
  @Public()
  @SkipThrottle()
  @Post('webhook')
  @HttpCode(200)
  webhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-hub-signature-256') firma: string | undefined,
    @Body() payload: WaPayload,
  ) {
    if (this.servicio.modo !== 'webhook') throw new NotFoundException();
    const secreto = process.env.WHATSAPP_APP_SECRET ?? '';
    if (!secreto || !firma || !req.rawBody) throw new UnauthorizedException();
    if (!igual(firma, firmaMeta(req.rawBody, secreto))) {
      throw new UnauthorizedException();
    }
    this.servicio.recibirWebhook(payload);
    return { ok: true };
  }
}
