import { PrismaService } from '../../prisma/prisma.service';
import { CatalogoIds } from './borrador';
import { CATEGORIA_POR_REVISAR } from '../../productos/productos.service';
import { normalizarTexto } from './alias.service';

export interface CategoriaCat {
  id: number;
  nombre: string;
}

export interface PresentacionCat {
  id: number;
  productoId: number;
  producto: string;
  descripcion: string;
  factor: number;
  precio: number;
  codigo: string | null;
}

/** Catálogo activo (productos y presentaciones) tal como lo ve el modelo. */
export class Catalogo implements CatalogoIds {
  readonly porId = new Map<number, PresentacionCat>();

  /** Categorías que ella puede elegir (sin la de "Por revisar"). */
  readonly categorias: CategoriaCat[];

  constructor(
    presentaciones: PresentacionCat[],
    categorias: CategoriaCat[] = [],
  ) {
    for (const p of presentaciones) this.porId.set(p.id, p);
    this.categorias = categorias;
  }

  tieneCategoria(id: number): boolean {
    return this.categorias.some((c) => c.id === id);
  }

  nombreCategoria(id: number): string | null {
    return this.categorias.find((c) => c.id === id)?.nombre ?? null;
  }

  /** Presentación activa que ya usa ese código de barras. */
  porCodigo(codigo: string): PresentacionCat | undefined {
    for (const p of this.porId.values()) if (p.codigo === codigo) return p;
    return undefined;
  }

  /** Presentaciones de productos activos con el mismo nombre (normalizado). */
  porNombre(nombre: string): PresentacionCat[] {
    const n = normalizarTexto(nombre);
    return [...this.porId.values()].filter(
      (p) => normalizarTexto(p.producto) === n,
    );
  }

  /** Texto compacto de categorías para el prompt: `[id nombre]`. */
  categoriasParaPrompt(): string {
    if (this.categorias.length === 0) return '(sin categorías)';
    return this.categorias.map((c) => `[${c.id} ${c.nombre}]`).join(' ');
  }

  tienePresentacion(id: number): boolean {
    return this.porId.has(id);
  }

  /** Texto compacto para el prompt: una línea por producto. */
  paraPrompt(): string {
    const porProducto = new Map<number, PresentacionCat[]>();
    for (const p of this.porId.values()) {
      const lista = porProducto.get(p.productoId) ?? [];
      lista.push(p);
      porProducto.set(p.productoId, lista);
    }
    if (porProducto.size === 0) return '(catálogo vacío)';
    return [...porProducto.values()]
      .map((lista) => {
        const pres = lista
          .map(
            (p) =>
              `[${p.id} "${p.descripcion}" x${p.factor} $${p.precio.toFixed(2)}${
                p.codigo ? ` cb:${p.codigo}` : ''
              }]`,
          )
          .join(' ');
        return `${lista[0].producto}: ${pres}`;
      })
      .join('\n');
  }
}

export async function cargarCatalogo(prisma: PrismaService): Promise<Catalogo> {
  const productos = await prisma.productos.findMany({
    where: { activo: true },
    include: { presentaciones: true },
    orderBy: { id: 'asc' },
  });
  const categorias = await prisma.categorias.findMany({
    where: { nombre: { not: CATEGORIA_POR_REVISAR } },
    orderBy: { nombre: 'asc' },
  });
  const lista: PresentacionCat[] = [];
  for (const prod of productos) {
    for (const p of prod.presentaciones) {
      lista.push({
        id: p.id,
        productoId: prod.id,
        producto: prod.nombre,
        descripcion: p.descripcion,
        factor: Number(p.factor_conversion),
        precio: Number(p.precio_venta),
        codigo: p.codigo_barras,
      });
    }
  }
  return new Catalogo(
    lista,
    categorias.map((c) => ({ id: c.id, nombre: c.nombre })),
  );
}
