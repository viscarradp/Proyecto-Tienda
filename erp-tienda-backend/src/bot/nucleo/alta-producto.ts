import { HttpException, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { ProductosService } from '../../productos/productos.service';
import { PresentacionVenta } from './borrador';
import { BorradorProducto, limpiarNombre } from './borrador-producto';
import { Catalogo } from './catalogo';
import { BotonBot, RespuestaBot } from './contrato';
import { BOTON_REGISTRAR_COMPRA } from './menu';
import { dinero, recortar } from './resumen';

export const MINUTOS_PARA_DESHACER_PRODUCTO = 10;

export type ResultadoAlta =
  | {
      ok: true;
      id: number;
      nombre: string;
      presentaciones: { descripcion: string; precio: number }[];
      categoria: string | null;
    }
  | { ok: false; mensaje: string; codigoRepetido: boolean };

export function mensajeDeHttp(err: HttpException): string {
  const r = err.getResponse();
  const m = typeof r === 'string' ? r : (r as { message?: unknown }).message;
  return Array.isArray(m)
    ? m.join(' ')
    : typeof m === 'string'
      ? m
      : err.message;
}

/**
 * Alta y deshacer de productos desde el chat. Usa `ProductosService` tal cual:
 * con categoría, `create`; sin categoría, `createRapido` (queda "Por revisar",
 * igual que el alta rápida del punto de venta).
 */
export class AltaProductoBot {
  private readonly logger = new Logger(AltaProductoBot.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly productos: ProductosService,
  ) {}

  /**
   * Crea el producto con TODAS sus presentaciones de venta (una sola operación).
   * Con categoría, `create`; sin categoría, "Por revisar": `createRapido` si
   * trae una sola presentación y `createPorRevisar` si trae varias. Devuelve el
   * producto creado (con sus presentaciones) o lanza lo que lance el servicio.
   */
  async crearProducto(
    nombre: string,
    categoriaId: number | null,
    presentaciones: PresentacionVenta[],
  ) {
    const dtos = presentaciones.map((p) => ({
      descripcion: p.descripcion,
      factor_conversion: p.factor,
      precio_venta: p.precio_venta ?? 0,
      codigo_barras: p.codigo_barras,
    }));
    if (categoriaId !== null) {
      return this.productos.create({
        nombre,
        categoria_id: categoriaId,
        presentaciones: dtos,
      });
    }
    if (dtos.length === 1 && dtos[0].factor_conversion === 1) {
      return this.productos.createRapido({
        nombre,
        precio_venta: dtos[0].precio_venta,
        descripcion: dtos[0].descripcion,
        codigo_barras: dtos[0].codigo_barras,
      });
    }
    return this.productos.createPorRevisar(nombre, dtos);
  }

  async crear(b: BorradorProducto, cat: Catalogo): Promise<ResultadoAlta> {
    const nombre = limpiarNombre(b.nombre ?? '');
    // Una categoría que se borró mientras tanto: queda "Por revisar".
    const categoriaId =
      b.categoria_id !== null && cat.tieneCategoria(b.categoria_id)
        ? b.categoria_id
        : null;
    try {
      const creado = await this.crearProducto(
        nombre,
        categoriaId,
        b.presentaciones,
      );
      return {
        ok: true,
        id: creado.id,
        nombre: creado.nombre,
        presentaciones: b.presentaciones.map((p) => ({
          descripcion: p.descripcion,
          precio: p.precio_venta ?? 0,
        })),
        categoria:
          categoriaId !== null ? cat.nombreCategoria(categoriaId) : null,
      };
    } catch (err) {
      if (err instanceof HttpException) {
        const mensaje = mensajeDeHttp(err);
        return {
          ok: false,
          mensaje,
          codigoRepetido: /código de barras/i.test(mensaje),
        };
      }
      this.logger.error(
        `Falló el alta del producto: ${err instanceof Error ? err.message : 'desconocido'}`,
      );
      throw err;
    }
  }

  textoListo(r: Extract<ResultadoAlta, { ok: true }>): RespuestaBot {
    const primera =
      r.presentaciones.length === 1
        ? `Listo, agregué «${r.nombre}» a ${dinero(r.presentaciones[0].precio)}.`
        : `Listo, agregué «${r.nombre}» con ${r.presentaciones.length} presentaciones: ${r.presentaciones
            .map((p) => `${p.descripcion} ${dinero(p.precio)}`)
            .join(', ')}.`;
    const lineas = [
      primera,
      r.categoria
        ? `Categoría: ${r.categoria}.`
        : 'Quedó en «Por revisar»: ahí puedes ponerle categoría cuando quieras.',
      'Todavía no tiene existencias: entran cuando registres una compra.',
    ];
    const botones: BotonBot[] = [
      { texto: 'Deshacer', datos: `deshacerp:${r.id}` },
      BOTON_REGISTRAR_COMPRA,
    ];
    return { texto: recortar(lineas.join('\n')), botones: [botones] };
  }

  /** Deshace un producto recién agregado (10 minutos). Borra o desactiva. */
  async deshacer(productoId: number): Promise<RespuestaBot> {
    if (!Number.isInteger(productoId)) {
      return { texto: 'No encuentro ese producto.' };
    }
    const producto = await this.prisma.productos.findUnique({
      where: { id: productoId },
    });
    if (!producto) {
      return { texto: 'Ese producto ya no existe; no hay nada que deshacer.' };
    }
    if (!producto.activo) {
      return { texto: `«${producto.nombre}» ya estaba deshecho.` };
    }
    const minutos =
      (Date.now() - (producto.created_at?.getTime() ?? 0)) / 60_000;
    if (minutos > MINUTOS_PARA_DESHACER_PRODUCTO) {
      return {
        texto: `Ya pasaron más de ${MINUTOS_PARA_DESHACER_PRODUCTO} minutos. Para quitar «${producto.nombre}», entra a la app (Inventario).`,
      };
    }
    try {
      const r = await this.productos.remove(productoId);
      return {
        texto: r.desactivado
          ? `Listo, quité «${r.nombre}». Ya tenía movimientos, así que quedó desactivado en vez de borrarse.`
          : `Listo, deshice «${r.nombre}»: ya no está en tu catálogo.`,
      };
    } catch (err) {
      if (err instanceof HttpException) {
        return { texto: `No pude deshacerlo: ${mensajeDeHttp(err)}` };
      }
      throw err;
    }
  }
}
