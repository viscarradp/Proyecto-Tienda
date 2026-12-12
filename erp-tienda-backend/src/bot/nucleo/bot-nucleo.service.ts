import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AjustesInventarioService } from '../../ajustes_inventario/ajustes_inventario.service';
import { CategoriasService } from '../../categorias/categorias.service';
import { ComprasService } from '../../compras/compras.service';
import { CuentasPorPagarService } from '../../cuentas_por_pagar/cuentas_por_pagar.service';
import { MovimientosFinancierosService } from '../../movimientos_financieros/movimientos_financieros.service';
import { PresentacionesService } from '../../presentaciones/presentaciones.service';
import { ProductosService } from '../../productos/productos.service';
import { ReportesService } from '../../reportes/reportes.service';
import { CreateCompraDto } from '../../compras/dto/create-compra.dto';
import {
  AliasService,
  claveAlias,
  claveUnidades,
  normalizarTexto,
} from './alias.service';
import {
  Borrador,
  huellaBorrador,
  LineaBorrador,
  ORIGENES_PAGO,
  OrigenPago,
  presentacionesVentaDe,
} from './borrador';
import { AltaProductoBot, ResultadoAlta } from './alta-producto';
import { BorradorProducto, huellaProducto } from './borrador-producto';
import { ejecutarAgente, ErrorAgente, ResultadoAgente } from './agente';
import { Catalogo, cargarCatalogo } from './catalogo';
import {
  aJson,
  conTurnos,
  deJson,
  Memoria,
  memoriaVacia,
  Propuesta,
  propuestaVacia,
  quitarCodigosEnConflicto,
  TEXTO_FOTO,
} from './conversacion';
import type { ContextoHerramientas } from './herramientas';
import {
  BOTON_MENU,
  EnCurso,
  esPedidoDeMenu,
  INTENCION_DE_MENU,
  respuestaMenu,
} from './menu';
import {
  AccionBot,
  BotNucleo,
  EntradaBot,
  ImagenBot,
  RespuestaBot,
} from './contrato';
import { CLIENTE_LLM, ErrorLlm } from './llm/cliente-llm';
import type { ClienteLlm } from './llm/cliente-llm';
import {
  BOTON_CANCELAR,
  convertirLotes,
  dinero,
  evaluarBorrador,
  quitarPaqueteRedundante,
  recortar,
  respuestaBorrador,
} from './resumen';
import {
  evaluarProducto,
  respuestaProducto,
  BOTON_QUITAR_CODIGO,
} from './resumen-producto';
import { validarDatosProducto } from './borrador-producto';
import {
  cargarDatosOperacion,
  EjecutorOperacionesBot,
  esPropuestaOperacion,
  evaluarOperacion,
  huellaOperacion,
  ORIGENES_FONDO_SIMPLE,
  OrigenFondoSimple,
  PropuestaOperacion,
  respuestaOperacion,
  ResultadoEjecucion,
} from './operaciones';

const HORAS_VIDA_BORRADOR = 24;
const MINUTOS_PARA_DESHACER = 10;
const MAX_BASE64 = 10_000_000;
/** Los chats de WhatsApp llevan el prefijo `wa:` (ver adaptador de WhatsApp). */
const motivoDeshacer = (chatId: string) =>
  `Deshecho desde ${chatId.startsWith('wa:') ? 'WhatsApp' : 'Telegram'}`;

const MSG_NO_PUDE = 'No pude leer eso ahora, intenta de nuevo en un momento.';
const MSG_COMPRA_CAMBIO =
  'Esa compra cambió después de ese mensaje. Esto es lo que tengo ahora:';
const MSG_PRODUCTO_CAMBIO =
  'Ese producto cambió después de ese mensaje. Esto es lo que tengo ahora:';
const MSG_OPERACION_CAMBIO =
  'Esa operación cambió después de ese mensaje. Esto es lo que tengo ahora:';
const MSG_DESCARTADO = 'Listo, descarté lo que llevábamos.';
const MSG_SIN_TEXTO = 'No te entendí bien. ¿Qué quieres hacer?';

const ORIGEN_A_COMPRA: Record<
  OrigenPago,
  { estado_pago: string; origen_fondos?: string }
> = {
  GAVETA: { estado_pago: 'PAGADO', origen_fondos: 'CAJA_POS' },
  BOVEDA: { estado_pago: 'PAGADO', origen_fondos: 'CAJA_GENERAL' },
  CAPITAL: { estado_pago: 'PAGADO', origen_fondos: 'CAPITAL_DUEÑOS' },
  CREDITO: { estado_pago: 'AL_CREDITO' },
};

interface Conversacion {
  memoria: Memoria;
  estado: string;
}

const enCursoDe = (p: Propuesta | null): EnCurso | null =>
  propuestaVacia(p) ? null : p!.tipo;

/**
 * Núcleo del bot: un AGENTE con herramientas. El modelo conversa, consulta la
 * base con herramientas de lectura y PROPONE (compra o producto); el código
 * valida cada propuesta y arma el resumen con los números. Solo cuando la dueña
 * toca "Sí, guardar" el código llama a los servicios existentes: el modelo no
 * tiene ninguna herramienta de escritura.
 */
@Injectable()
export class BotNucleoService implements BotNucleo {
  private readonly logger = new Logger(BotNucleoService.name);
  /** Una cola por chat: dos mensajes seguidos no se pisan el borrador. */
  private readonly colas = new Map<string, Promise<unknown>>();
  private readonly altaProducto: AltaProductoBot;
  private readonly ejecutorOps: EjecutorOperacionesBot;

  constructor(
    private readonly prisma: PrismaService,
    private readonly compras: ComprasService,
    private readonly productos: ProductosService,
    private readonly alias: AliasService,
    @Inject(CLIENTE_LLM) private readonly llm: ClienteLlm,
    private readonly categorias: CategoriasService,
    private readonly presentaciones: PresentacionesService,
    private readonly movimientos: MovimientosFinancierosService,
    private readonly cuentas: CuentasPorPagarService,
    private readonly ajustes: AjustesInventarioService,
    private readonly reportes: ReportesService,
  ) {
    this.altaProducto = new AltaProductoBot(prisma, productos);
    this.ejecutorOps = new EjecutorOperacionesBot(
      prisma,
      categorias,
      productos,
      presentaciones,
      movimientos,
      cuentas,
      ajustes,
    );
  }

  recibirMensaje(e: EntradaBot): Promise<RespuestaBot> {
    return this.enCola(e.chatId, () => this.procesarMensaje(e));
  }

  recibirAccion(a: AccionBot): Promise<RespuestaBot> {
    return this.enCola(a.chatId, () => this.procesarAccion(a));
  }

  // ── Infraestructura ───────────────────────────────────────────────────────

  private enCola(
    chatId: string,
    fn: () => Promise<RespuestaBot>,
  ): Promise<RespuestaBot> {
    const anterior = this.colas.get(chatId) ?? Promise.resolve();
    const siguiente = anterior
      .catch(() => undefined)
      .then(async () => {
        try {
          return await fn();
        } catch (err) {
          this.logger.error(
            `Error en el bot: ${err instanceof Error ? err.message : 'desconocido'}`,
          );
          return { texto: MSG_NO_PUDE };
        }
      });
    this.colas.set(chatId, siguiente);
    void siguiente.then(() => {
      if (this.colas.get(chatId) === siguiente) this.colas.delete(chatId);
    });
    return siguiente;
  }

  private async esDuena(usuarioId: number): Promise<boolean> {
    const u = await this.prisma.usuarios.findUnique({
      where: { id: usuarioId },
      select: { rol: true, activo: true },
    });
    return !!u && u.activo && u.rol === 'ADMIN';
  }

  private async cargarConversacion(
    chatId: string,
    usuarioId: number,
  ): Promise<Conversacion | null> {
    const fila = await this.prisma.bot_conversaciones.findUnique({
      where: { chat_id: chatId },
    });
    if (!fila) return null;
    const vieja =
      Date.now() - fila.actualizado_en.getTime() >
      HORAS_VIDA_BORRADOR * 3600_000;
    const memoria =
      vieja || fila.usuario_id !== usuarioId ? null : deJson(fila.borrador);
    // Vieja, de otra persona, o una fila de antes sin nada que conservar:
    // es una conversación nueva.
    if (!memoria) {
      await this.prisma.bot_conversaciones.deleteMany({
        where: { chat_id: chatId },
      });
      return null;
    }
    // Un "guardando" de hace minutos quedó colgado (se cayó el servidor): se libera.
    let estado = fila.estado;
    if (
      estado === 'GUARDANDO' &&
      Date.now() - fila.actualizado_en.getTime() > 2 * 60_000
    ) {
      estado = 'BORRADOR';
      await this.prisma.bot_conversaciones.updateMany({
        where: { chat_id: chatId },
        data: { estado },
      });
    }
    return { memoria, estado };
  }

  private async persistir(
    chatId: string,
    usuarioId: number,
    memoria: Memoria,
    estado = 'BORRADOR',
  ): Promise<void> {
    const json = aJson(memoria);
    await this.prisma.bot_conversaciones.upsert({
      where: { chat_id: chatId },
      create: {
        chat_id: chatId,
        usuario_id: usuarioId,
        borrador: json,
        estado,
      },
      update: { usuario_id: usuarioId, borrador: json, estado },
    });
  }

  private descartar(chatId: string) {
    return this.prisma.bot_conversaciones.deleteMany({
      where: { chat_id: chatId },
    });
  }

  private async resumenDe(
    p: Propuesta,
    catalogo: Catalogo,
  ): Promise<RespuestaBot> {
    if (p.tipo === 'compra') return respuestaBorrador(p.borrador, catalogo);
    if (p.tipo === 'producto') return respuestaProducto(p.borrador, catalogo);
    const datos = await cargarDatosOperacion(this.prisma, p);
    return respuestaOperacion(p, catalogo, datos);
  }

  // ── Mensajes ──────────────────────────────────────────────────────────────

  private async procesarMensaje(e: EntradaBot): Promise<RespuestaBot> {
    if (!(await this.esDuena(e.usuarioId))) {
      return { texto: 'Esto lo hace la dueña (administradora).' };
    }
    const texto = (e.texto ?? '').trim();
    const norm = normalizarTexto(texto);

    // Sin IA: cancelar y menú.
    if (norm === 'cancelar' || norm.startsWith('/cancelar')) {
      await this.descartar(e.chatId);
      return respuestaMenu(
        null,
        `${MSG_DESCARTADO} Cuando quieras, cuéntame otra compra o un producto.`,
      );
    }
    const imagenes: ImagenBot[] = [
      ...(e.imagen ? [e.imagen] : []),
      ...(e.imagenes ?? []),
    ];
    if (imagenes.some((img) => img.base64.length > MAX_BASE64)) {
      return {
        texto:
          'La foto es muy pesada. Mándala más chica o escríbeme lo que compraste.',
      };
    }

    const conv = await this.cargarConversacion(e.chatId, e.usuarioId);
    if (conv?.estado === 'GUARDANDO') {
      return { texto: 'Estoy guardando lo anterior, espera un momento.' };
    }
    if (imagenes.length === 0 && esPedidoDeMenu(texto)) {
      return respuestaMenu(enCursoDe(conv?.memoria.propuesta ?? null));
    }
    return this.conAgente(e.chatId, e.usuarioId, texto, imagenes, conv);
  }

  /** Pasa el mensaje al agente y arma la respuesta: texto del modelo + resumen del código. */
  private async conAgente(
    chatId: string,
    usuarioId: number,
    texto: string,
    imagenes: ImagenBot[],
    conv: Conversacion | null,
  ): Promise<RespuestaBot> {
    const catalogo = await cargarCatalogo(this.prisma);
    const memoria = conv?.memoria ?? memoriaVacia();
    const ctx: ContextoHerramientas = {
      prisma: this.prisma,
      catalogo,
      propuesta: memoria.propuesta,
      tocada: false,
      mostrarMenu: false,
      aplicarAlias: (nuevo, previo) =>
        this.aplicarAlias(nuevo, previo, catalogo),
      reportes: this.reportes,
    };

    let r: ResultadoAgente;
    try {
      r = await ejecutarAgente(
        this.llm,
        ctx,
        { texto, imagenes, memoria },
        this.logger,
      );
    } catch (err) {
      // Si la IA falla o se pasa del límite no se toca el estado: todo sigue como estaba.
      if (err instanceof ErrorLlm || err instanceof ErrorAgente) {
        this.logger.warn(`El agente no pudo responder: ${err.message}`);
        return { texto: MSG_NO_PUDE };
      }
      throw err;
    }

    const propuesta = propuestaVacia(r.propuesta) ? null : r.propuesta;
    let respuesta: RespuestaBot;
    if (r.tocada && propuesta) {
      // Los números los muestra el código, nunca el modelo.
      const resumen = await this.resumenDe(propuesta, catalogo);
      respuesta = {
        texto: recortar(
          r.texto ? `${r.texto}\n\n${resumen.texto}` : resumen.texto,
        ),
        botones: resumen.botones,
      };
    } else if (r.mostrarMenu) {
      const menu = respuestaMenu(enCursoDe(propuesta));
      respuesta = {
        texto: recortar(r.texto || menu.texto),
        botones: menu.botones,
      };
    } else {
      respuesta = { texto: recortar(r.texto || MSG_SIN_TEXTO) };
    }

    const prefijoFoto =
      imagenes.length > 1
        ? `[${imagenes.length} fotos]`
        : imagenes.length === 1
          ? TEXTO_FOTO
          : '';
    const dijoLa = prefijoFoto ? `${prefijoFoto} ${texto}`.trim() : texto;
    await this.persistir(
      chatId,
      usuarioId,
      conTurnos(memoria, dijoLa, r.texto || respuesta.texto, propuesta),
    );
    return respuesta;
  }

  /**
   * Si el texto de una línea coincide EXACTAMENTE con un alias, el código fija
   * la presentación aunque el modelo dude. Excepción: en una corrección, si la
   * dueña ya tenía esa línea con otra presentación y el modelo la cambió a
   * propósito, se respeta el cambio. Después, si una línea trae paquete sin
   * saber cuántas trae, se rellena con lo que ella confirmó antes.
   */
  private async aplicarAlias(
    nuevo: Borrador,
    previo: Borrador | null,
    catalogo: Catalogo,
  ): Promise<Borrador> {
    const proveedor = nuevo.proveedor ?? previo?.proveedor ?? null;
    nuevo = {
      ...nuevo,
      lineas: quitarPaqueteRedundante(nuevo.lineas, catalogo),
    };
    const exactos = await this.alias.buscarExactos(
      nuevo.lineas.map((l) => ({
        texto: l.texto_original,
        paquete: l.paquete?.descripcion ?? null,
      })),
      proveedor,
    );
    const previas = new Map<string, number | null>();
    for (const l of previo?.lineas ?? []) {
      previas.set(normalizarTexto(l.texto_original), l.presentacion_id);
    }
    let lineas: LineaBorrador[] = nuevo.lineas.map((l) => {
      const id = exactos.get(
        claveAlias(l.texto_original, l.paquete?.descripcion ?? null),
      );
      if (id === undefined || !catalogo.tienePresentacion(id)) return l;
      const antes = previas.get(normalizarTexto(l.texto_original));
      const corregidaAPropósito =
        antes !== undefined &&
        antes !== null &&
        l.presentacion_id !== null &&
        l.presentacion_id !== antes;
      if (corregidaAPropósito) return l;
      return { ...l, presentacion_id: id, confianza: 'alta' as const };
    });

    lineas = quitarPaqueteRedundante(lineas, catalogo);
    const pedidas = lineas.flatMap((l) =>
      l.paquete &&
      (l.paquete.unidades === null || l.paquete.unidades === undefined) &&
      l.presentacion_id !== null
        ? [
            {
              texto: l.texto_original,
              paquete: l.paquete.descripcion,
              presentacionId: l.presentacion_id,
            },
          ]
        : [],
    );
    const unidades = await this.alias.buscarUnidadesPaquete(pedidas, proveedor);
    if (unidades.size > 0) {
      lineas = lineas.map((l) => {
        if (!l.paquete || l.presentacion_id === null) return l;
        if (l.paquete.unidades !== null && l.paquete.unidades !== undefined) {
          return l;
        }
        const u = unidades.get(
          claveUnidades(
            l.texto_original,
            l.paquete.descripcion,
            l.presentacion_id,
          ),
        );
        return u === undefined
          ? l
          : { ...l, paquete: { ...l.paquete, unidades: u } };
      });
    }
    return { ...nuevo, lineas };
  }

  // ── Botones ───────────────────────────────────────────────────────────────

  private async procesarAccion(a: AccionBot): Promise<RespuestaBot> {
    if (!(await this.esDuena(a.usuarioId))) {
      return { texto: 'Esto lo hace la dueña (administradora).' };
    }
    const [accion, param] = a.datos.split(':');

    if (accion === 'deshacer') return this.deshacer(a, Number(param));
    if (accion === 'deshacerp') {
      return this.altaProducto.deshacer(Number(param));
    }
    if (accion === 'deshacerc') {
      return this.ejecutorOps.deshacerCategoria(Number(param));
    }
    if (accion === 'deshacerm') {
      return this.ejecutorOps.deshacerMovimiento(
        Number(param),
        motivoDeshacer(a.chatId),
        a.usuarioId,
      );
    }
    if (accion === 'deshacera') {
      return this.ejecutorOps.deshacerAjuste(
        Number(param),
        motivoDeshacer(a.chatId),
        a.usuarioId,
      );
    }
    if (accion === 'cancelar') {
      await this.descartar(a.chatId);
      return respuestaMenu(null, `${MSG_DESCARTADO} ¿Qué quieres hacer?`);
    }
    if (accion === 'menu') return this.accionMenu(a, param);
    if (
      accion !== 'pago' &&
      accion !== 'guardar' &&
      accion !== 'guardarp' &&
      accion !== 'guardarop' &&
      accion !== 'origenop' &&
      accion !== 'quitarcodigo'
    ) {
      return {
        texto: 'No entendí ese botón. Toca Menú para ver qué puedo hacer.',
        botones: [[BOTON_MENU]],
      };
    }

    const conv = await this.cargarConversacion(a.chatId, a.usuarioId);
    const propuesta = conv?.memoria.propuesta ?? null;
    const esProducto = accion === 'guardarp';
    const esOperacion = accion === 'guardarop' || accion === 'origenop';
    const coincideTipo =
      !!propuesta &&
      (accion === 'quitarcodigo'
        ? propuesta.tipo === 'compra' || propuesta.tipo === 'producto'
        : esOperacion
          ? esPropuestaOperacion(propuesta)
          : esProducto
            ? propuesta.tipo === 'producto'
            : propuesta.tipo === 'compra');
    if (!conv || propuestaVacia(propuesta) || !coincideTipo) {
      return {
        texto: esProducto
          ? 'No tengo ningún producto pendiente. Dime qué producto quieres agregar.'
          : esOperacion
            ? 'No tengo ninguna operación pendiente. Dime qué quieres hacer.'
            : 'No tengo ninguna compra pendiente. Cuéntame qué compraste.',
        botones: [[BOTON_MENU]],
      };
    }
    if (conv.estado === 'GUARDANDO') {
      return { texto: 'Ya lo estoy guardando, espera un momento.' };
    }
    const catalogo = await cargarCatalogo(this.prisma);
    const guardarPropuesta = async (p: Propuesta) => {
      await this.persistir(a.chatId, a.usuarioId, {
        ...conv.memoria,
        propuesta: p,
      });
      return this.resumenDe(p, catalogo);
    };

    if (accion === 'quitarcodigo') {
      return guardarPropuesta(quitarCodigosEnConflicto(propuesta, catalogo));
    }

    if (esPropuestaOperacion(propuesta)) {
      if (accion === 'origenop') {
        if (!ORIGENES_FONDO_SIMPLE.includes(param as OrigenFondoSimple)) {
          return { texto: 'No entendí ese botón. Escríbeme cómo pagaste.' };
        }
        const origen = param as OrigenFondoSimple;
        if (propuesta.tipo === 'gasto') {
          return guardarPropuesta({
            tipo: 'gasto',
            borrador: { ...propuesta.borrador, origen_fondos: origen },
          });
        }
        if (propuesta.tipo === 'abono') {
          return guardarPropuesta({
            tipo: 'abono',
            borrador: { ...propuesta.borrador, origen },
          });
        }
        return this.resumenDe(propuesta, catalogo);
      }
      if (param !== huellaOperacion(propuesta)) {
        const actual = await this.resumenDe(propuesta, catalogo);
        return {
          ...actual,
          texto: recortar(`${MSG_OPERACION_CAMBIO}\n\n${actual.texto}`),
        };
      }
      return this.guardarOperacion(a, conv.memoria, propuesta, catalogo);
    }

    if (propuesta.tipo === 'producto') {
      // Igual que en las compras: un botón de un resumen viejo no guarda.
      if (param !== huellaProducto(propuesta.borrador)) {
        const actual = respuestaProducto(propuesta.borrador, catalogo);
        return {
          ...actual,
          texto: recortar(`${MSG_PRODUCTO_CAMBIO}\n\n${actual.texto}`),
        };
      }
      return this.guardarProducto(a, propuesta.borrador, catalogo);
    }

    const compra = propuesta.borrador;
    if (accion === 'pago') {
      if (!ORIGENES_PAGO.includes(param as OrigenPago)) {
        return { texto: 'No entendí ese botón. Escríbeme cómo pagaste.' };
      }
      return guardarPropuesta({
        tipo: 'compra',
        borrador: { ...compra, origen_pago: param as OrigenPago },
      });
    }
    // El botón trae la huella del borrador que ella miraba: si el borrador
    // cambió (o el botón es de antes de la huella), no se guarda.
    if (param !== huellaBorrador(compra)) {
      const actual = respuestaBorrador(compra, catalogo);
      return {
        ...actual,
        texto: recortar(`${MSG_COMPRA_CAMBIO}\n\n${actual.texto}`),
      };
    }
    return this.guardar(a, conv.memoria, compra, catalogo);
  }

  private async guardarOperacion(
    a: AccionBot,
    memoria: Memoria,
    propuesta: PropuestaOperacion,
    catalogo: Catalogo,
  ): Promise<RespuestaBot> {
    const datos = await cargarDatosOperacion(this.prisma, propuesta);
    if (!evaluarOperacion(propuesta, catalogo, datos).completo) {
      return respuestaOperacion(propuesta, catalogo, datos);
    }
    const reclamado = await this.prisma.bot_conversaciones.updateMany({
      where: { chat_id: a.chatId, estado: 'BORRADOR' },
      data: { estado: 'GUARDANDO' },
    });
    if (reclamado.count === 0) {
      return { texto: 'Ya lo estoy guardando, espera un momento.' };
    }
    const liberar = () =>
      this.prisma.bot_conversaciones.updateMany({
        where: { chat_id: a.chatId },
        data: { estado: 'BORRADOR' },
      });

    let r: ResultadoEjecucion;
    try {
      r = await this.ejecutorOps.ejecutar(propuesta, a.usuarioId);
    } catch (err) {
      await liberar();
      throw err;
    }
    if (!r.ok) {
      if (r.quitarOrigen) {
        const restaurada: PropuestaOperacion =
          propuesta.tipo === 'gasto'
            ? {
                tipo: 'gasto',
                borrador: { ...propuesta.borrador, origen_fondos: null },
              }
            : propuesta.tipo === 'abono'
              ? {
                  tipo: 'abono',
                  borrador: { ...propuesta.borrador, origen: null },
                }
              : propuesta;
        await this.persistir(a.chatId, a.usuarioId, {
          ...memoria,
          propuesta: restaurada,
        });
        const actual = await this.resumenDe(restaurada, catalogo);
        return {
          ...actual,
          texto: recortar(`${r.mensaje}\n\n${actual.texto}`),
        };
      }
      await liberar();
      return {
        texto: recortar(
          `No pude guardar: ${r.mensaje}\nTu borrador sigue aquí; corrígelo o toca Cancelar.`,
        ),
        botones: [[BOTON_CANCELAR]],
      };
    }
    try {
      await this.descartar(a.chatId);
    } catch (e) {
      this.logger.warn(
        `No se pudo limpiar el borrador: ${e instanceof Error ? e.message : 'error'}`,
      );
    }
    return r.respuesta;
  }

  /** Botones del menú: inicio, seguir, o una intención que se le pasa al agente. */
  private async accionMenu(a: AccionBot, param: string): Promise<RespuestaBot> {
    const conv = await this.cargarConversacion(a.chatId, a.usuarioId);
    if (conv?.estado === 'GUARDANDO') {
      return { texto: 'Estoy guardando lo anterior, espera un momento.' };
    }
    const propuesta = conv?.memoria.propuesta ?? null;
    const enCurso = enCursoDe(propuesta);
    if (param === 'inicio') return respuestaMenu(enCurso);
    if (param === 'seguir') {
      if (!propuesta || !enCurso) return respuestaMenu(null);
      return this.resumenDe(propuesta, await cargarCatalogo(this.prisma));
    }
    const intencion = INTENCION_DE_MENU[param];
    if (!intencion) return respuestaMenu(enCurso);
    return this.conAgente(a.chatId, a.usuarioId, intencion, [], conv);
  }

  private async guardarProducto(
    a: AccionBot,
    borrador: BorradorProducto,
    catalogo: Catalogo,
  ): Promise<RespuestaBot> {
    // Lo mismo que validaría el DTO, antes de tocar la base.
    const invalido = validarDatosProducto(borrador);
    if (invalido || !evaluarProducto(borrador, catalogo).completo) {
      const actual = respuestaProducto(borrador, catalogo);
      return {
        ...actual,
        texto: recortar(
          invalido ? `${invalido}\n\n${actual.texto}` : actual.texto,
        ),
      };
    }

    // Se reclama el borrador: un segundo toque del botón no guarda dos veces.
    const reclamado = await this.prisma.bot_conversaciones.updateMany({
      where: { chat_id: a.chatId, estado: 'BORRADOR' },
      data: { estado: 'GUARDANDO' },
    });
    if (reclamado.count === 0) {
      return { texto: 'Ya lo estoy guardando, espera un momento.' };
    }
    const liberar = () =>
      this.prisma.bot_conversaciones.updateMany({
        where: { chat_id: a.chatId },
        data: { estado: 'BORRADOR' },
      });

    let r: ResultadoAlta;
    try {
      r = await this.altaProducto.crear(borrador, catalogo);
    } catch (err) {
      await liberar();
      throw err;
    }
    if (!r.ok) {
      await liberar();
      if (r.codigoRepetido) {
        return {
          texto: recortar(`${r.mensaje}. Dime otro código o quítalo.`),
          botones: [[BOTON_QUITAR_CODIGO, BOTON_CANCELAR]],
        };
      }
      return {
        texto: recortar(
          `No pude guardar el producto: ${r.mensaje}\nTu borrador sigue aquí; corrígelo o toca Cancelar.`,
        ),
        botones: [[BOTON_CANCELAR]],
      };
    }
    try {
      await this.descartar(a.chatId);
    } catch (e) {
      // El producto ya quedó guardado: no se reporta como falla.
      this.logger.warn(
        `No se pudo limpiar el borrador: ${e instanceof Error ? e.message : 'error'}`,
      );
    }
    return this.altaProducto.textoListo(r);
  }

  private async guardar(
    a: AccionBot,
    memoria: Memoria,
    borrador: Borrador,
    catalogo: Catalogo,
  ): Promise<RespuestaBot> {
    if (!evaluarBorrador(borrador, catalogo).completo) {
      return respuestaBorrador(borrador, catalogo);
    }

    // Se reclama el borrador: un segundo toque del botón no guarda dos veces.
    const reclamado = await this.prisma.bot_conversaciones.updateMany({
      where: { chat_id: a.chatId, estado: 'BORRADOR' },
      data: { estado: 'GUARDANDO' },
    });
    if (reclamado.count === 0) {
      return { texto: 'Ya la estoy guardando, espera un momento.' };
    }
    const guardarBorrador = (b: Borrador, estado?: string) =>
      this.persistir(
        a.chatId,
        a.usuarioId,
        { ...memoria, propuesta: { tipo: 'compra', borrador: b } },
        estado,
      );

    let actual = borrador;
    const creados: string[] = [];
    try {
      // 1. Productos nuevos, con todas sus presentaciones de venta. Cada uno
      //    pasa a ser una línea y el borrador se guarda, para no duplicarlos si
      //    la compra falla.
      while (actual.productos_nuevos.length > 0) {
        const nuevo = actual.productos_nuevos[0];
        const creada = await this.crearProductoNuevo(nuevo, catalogo);
        creados.push(nuevo.nombre);
        actual = {
          ...actual,
          productos_nuevos: actual.productos_nuevos.slice(1),
          lineas: [
            ...actual.lineas,
            {
              texto_original: nuevo.texto_original,
              presentacion_id: creada.presentacionId,
              cantidad: nuevo.cantidad,
              paquete: creada.paquete,
              total_linea: nuevo.total_linea,
              precio_unitario: null,
              confianza: 'alta',
            },
          ],
        };
        await guardarBorrador(actual, 'GUARDANDO');
      }

      // 2. La compra, con la misma regla de la app (FIFO, avisos, autor).
      const cat = await cargarCatalogo(this.prisma);
      const lotes = convertirLotes(actual, cat);
      if (!lotes) throw new Error('El borrador no se pudo convertir');
      const pago = ORIGEN_A_COMPRA[actual.origen_pago!];
      const dto: CreateCompraDto = {
        proveedor: actual.proveedor!,
        estado_pago: pago.estado_pago,
        origen_fondos: pago.origen_fondos,
        detalles_lotes: lotes.map((l) => ({
          producto_id: l.productoId,
          costo_unitario_adquisicion: l.conversion.costoUnitario,
          cantidad_inicial: l.conversion.cantidadBase,
        })),
      };
      const compra = await this.compras.create(dto, a.usuarioId);

      await this.alias.registrar(actual, a.usuarioId);
      try {
        await this.descartar(a.chatId);
      } catch (e) {
        // La compra ya quedó guardada: no se reporta como falla.
        this.logger.warn(
          `No se pudo limpiar el borrador: ${e instanceof Error ? e.message : 'error'}`,
        );
      }

      const avisos = (compra as { avisos?: string[] }).avisos ?? [];
      const texto = [
        `Listo: compra #${compra.id} por ${dinero(Number(compra.monto_total))}.`,
        ...(creados.length > 0
          ? [`Productos nuevos creados: ${creados.join(', ')}.`]
          : []),
        ...avisos,
      ].join('\n');
      return {
        texto: recortar(texto),
        botones: [
          [{ texto: 'Deshacer', datos: `deshacer:${compra.id}` }, BOTON_MENU],
        ],
      };
    } catch (err) {
      const { texto, quitarPago } = this.traducirError(err, actual);
      const restaurado: Borrador = quitarPago
        ? { ...actual, origen_pago: null }
        : actual;
      await guardarBorrador(restaurado);
      if (quitarPago) {
        const r = respuestaBorrador(
          restaurado,
          await cargarCatalogo(this.prisma),
        );
        return { ...r, texto: recortar(`${texto}\n\n${r.texto}`) };
      }
      return { texto, botones: [[BOTON_CANCELAR]] };
    }
  }

  /**
   * Crea el producto nuevo con TODAS sus presentaciones de venta (categoría si
   * la eligió; si no, "Por revisar"). Devuelve la presentación que representa
   * la línea de compra y, si lo comprado venía por paquete, el paquete de la línea.
   */
  private async crearProductoNuevo(
    n: Borrador['productos_nuevos'][number],
    catalogo: Catalogo,
  ): Promise<{ presentacionId: number; paquete: LineaBorrador['paquete'] }> {
    const categoriaId =
      n.categoria_id != null && catalogo.tieneCategoria(n.categoria_id)
        ? n.categoria_id
        : null;
    const producto = await this.altaProducto.crearProducto(
      n.nombre,
      categoriaId,
      presentacionesVentaDe(n),
    );
    const base =
      producto.presentaciones.find((p) => Number(p.factor_conversion) === 1) ??
      producto.presentaciones[0];
    // Lo comprado equivale a `razon` de la presentación elegida.
    const razon =
      Math.round(((n.factor ?? 1) / Number(base.factor_conversion)) * 1000) /
      1000;
    return {
      presentacionId: base.id,
      paquete:
        razon === 1
          ? null
          : {
              descripcion: n.descripcion_presentacion.slice(0, 50),
              unidades: razon,
            },
    };
  }

  private traducirError(
    err: unknown,
    borrador: Borrador,
  ): { texto: string; quitarPago: boolean } {
    if (err instanceof HttpException) {
      const r = err.getResponse();
      const m =
        typeof r === 'string' ? r : (r as { message?: unknown }).message;
      const msg = Array.isArray(m)
        ? m.join(' ')
        : typeof m === 'string'
          ? m
          : err.message;
      if (borrador.origen_pago === 'GAVETA' && /turno abierto/i.test(msg)) {
        return {
          texto: 'No hay caja abierta. ¿La pagaste de la bóveda o quedó fiada?',
          quitarPago: true,
        };
      }
      return {
        texto: `No pude guardar la compra: ${msg}\nTu borrador sigue aquí; corrígelo o toca Cancelar.`,
        quitarPago: false,
      };
    }
    this.logger.error(
      `Falló el guardado: ${err instanceof Error ? err.message : 'desconocido'}`,
    );
    return {
      texto:
        'No pude guardar la compra ahora. Tu borrador sigue aquí; intenta de nuevo en un momento.',
      quitarPago: false,
    };
  }

  private async deshacer(
    a: AccionBot,
    compraId: number,
  ): Promise<RespuestaBot> {
    if (!Number.isInteger(compraId))
      return { texto: 'No encuentro esa compra.' };
    const compra = await this.prisma.compras_inventario.findUnique({
      where: { id: compraId },
    });
    if (!compra || compra.usuario_id !== a.usuarioId) {
      return { texto: 'No encuentro esa compra entre las tuyas.' };
    }
    if (compra.anulado) {
      return { texto: `La compra #${compraId} ya estaba deshecha.` };
    }
    const minutos = (Date.now() - (compra.fecha?.getTime() ?? 0)) / 60_000;
    if (minutos > MINUTOS_PARA_DESHACER) {
      return {
        texto: `Ya pasaron más de ${MINUTOS_PARA_DESHACER} minutos. Para corregir la compra #${compraId}, entra a la app.`,
      };
    }
    try {
      const r = await this.compras.anular(
        compraId,
        motivoDeshacer(a.chatId),
        a.usuarioId,
      );
      const avisos = (r as { avisos?: string[] }).avisos ?? [];
      return {
        texto: recortar(
          [`Listo, deshice la compra #${compraId}.`, ...avisos].join('\n'),
        ),
      };
    } catch (err) {
      if (err instanceof HttpException) {
        return { texto: `No pude deshacerla: ${err.message}` };
      }
      throw err;
    }
  }
}
