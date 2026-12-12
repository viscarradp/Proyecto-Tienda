import { Module } from '@nestjs/common';
import { AjustesInventarioModule } from '../../ajustes_inventario/ajustes_inventario.module';
import { CategoriasModule } from '../../categorias/categorias.module';
import { ComprasModule } from '../../compras/compras.module';
import { CuentasPorPagarModule } from '../../cuentas_por_pagar/cuentas_por_pagar.module';
import { MovimientosFinancierosModule } from '../../movimientos_financieros/movimientos_financieros.module';
import { PresentacionesModule } from '../../presentaciones/presentaciones.module';
import { ProductosModule } from '../../productos/productos.module';
import { ReportesModule } from '../../reportes/reportes.module';
import { AliasService } from './alias.service';
import { BotNucleoService } from './bot-nucleo.service';
import { BOT_NUCLEO } from './contrato';
import { CLIENTE_LLM } from './llm/cliente-llm';
import { OpenRouterCliente } from './llm/openrouter.cliente';

/**
 * Núcleo del bot operativo. Provee `BOT_NUCLEO` (ver contrato.ts) para los
 * adaptadores de chat. PrismaService es global.
 */
@Module({
  imports: [
    ComprasModule,
    ProductosModule,
    CategoriasModule,
    PresentacionesModule,
    MovimientosFinancierosModule,
    CuentasPorPagarModule,
    AjustesInventarioModule,
    ReportesModule,
  ],
  providers: [
    AliasService,
    { provide: CLIENTE_LLM, useClass: OpenRouterCliente },
    { provide: BOT_NUCLEO, useClass: BotNucleoService },
  ],
  exports: [BOT_NUCLEO],
})
export class BotNucleoModule {}
