import { createHash } from 'crypto';
import { redondearA } from './conversion';

export type OrigenPago = 'GAVETA' | 'BOVEDA' | 'CREDITO' | 'CAPITAL';
export const ORIGENES_PAGO: readonly OrigenPago[] = [
  'GAVETA',
  'BOVEDA',
  'CREDITO',
  'CAPITAL',
];
export type Confianza = 'alta' | 'media' | 'baja';

/**
 * Lo que ella compró cuando NO es una presentación del catálogo ("Caja" de 24
 * unidades de la presentación elegida). `unidades` = cuántas de la presentación
 * elegida trae un paquete; null = no lo dijo (el sistema pregunta).
 */
export interface PaqueteBorrador {
  descripcion: string;
  unidades: number | null;
}

export interface LineaBorrador {
  texto_original: string;
  /** null = no se encontró en el catálogo. */
  presentacion_id: number | null;
  /** Por lo que ella nombró ("2" cajas): de la presentación, o del paquete si lo hay. */
  cantidad: number;
  /** Ausente en borradores viejos: equivale a null. */
  paquete: PaqueteBorrador | null;
  total_linea: number | null;
  precio_unitario: number | null;
  confianza: Confianza;
}

/** Una presentación de venta de un producto nuevo (factor = cuántas unidades base trae). */
export interface PresentacionVenta {
  descripcion: string;
  factor: number;
  /** null = no lo dijo (el sistema pregunta). */
  precio_venta: number | null;
  /** Solo dígitos. */
  codigo_barras: string | null;
}

export interface ProductoNuevoBorrador {
  texto_original: string;
  nombre: string;
  /** Solo categorías existentes. null = queda "Por revisar". */
  categoria_id?: number | null;
  /** Lo que compró ("Caja", "Unidad"). */
  descripcion_presentacion: string;
  /** Cuántas unidades sueltas trae lo comprado. null = no lo dijo (el sistema pregunta). */
  factor: number | null;
  /** Legado: cómo se vende suelto. Hoy va en `presentaciones_venta`. */
  unidad_venta: string | null;
  cantidad: number;
  total_linea: number | null;
  /** Legado: precio de la unidad suelta. Hoy va en `presentaciones_venta`. */
  precio_venta: number | null;
  /** Con qué presentaciones se vende. Ausente en borradores viejos: ver `presentacionesVentaDe`. */
  presentaciones_venta?: PresentacionVenta[];
}

/** Presentaciones de venta de un producto nuevo (los borradores viejos solo traen `precio_venta`). */
export function presentacionesVentaDe(
  p: Pick<
    ProductoNuevoBorrador,
    'presentaciones_venta' | 'precio_venta' | 'unidad_venta'
  >,
): PresentacionVenta[] {
  if (p.presentaciones_venta && p.presentaciones_venta.length > 0) {
    return p.presentaciones_venta;
  }
  return [
    {
      descripcion: p.unidad_venta ?? 'Unidad',
      factor: 1,
      precio_venta: p.precio_venta,
      codigo_barras: null,
    },
  ];
}

export interface Borrador {
  proveedor: string | null;
  origen_pago: OrigenPago | null;
  lineas: LineaBorrador[];
  productos_nuevos: ProductoNuevoBorrador[];
  total_factura: number | null;
  preguntas: string[];
}

export function borradorVacio(): Borrador {
  return {
    proveedor: null,
    origen_pago: null,
    lineas: [],
    productos_nuevos: [],
    total_factura: null,
    preguntas: [],
  };
}

/** JSON con las claves ordenadas a todo nivel (jsonb de Postgres reordena las claves). */
export function jsonCanonico(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(jsonCanonico).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const partes = Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${jsonCanonico(o[k])}`);
    return `{${partes.join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

/**
 * Huella corta (10 hex) del borrador: va en el botón "guardar" para saber qué
 * borrador estaba mirando ella al tocarlo. Estable ante el orden de las claves.
 */
export function huellaBorrador(b: Borrador): string {
  return createHash('sha256')
    .update(jsonCanonico(b))
    .digest('hex')
    .slice(0, 10);
}

/** Lo que el validador necesita saber del catálogo. */
export interface CatalogoIds {
  tienePresentacion(id: number): boolean;
}

export type ResultadoValidacion =
  | { ok: true; borrador: Borrador; advertencias: string[] }
  | { ok: false; error: string };

const MAX_DINERO = 999999.99;
const MAX_CANTIDAD = 99999;
const MAX_UNIDADES_PAQUETE = 10000;

export type Obj = Record<string, unknown>;

export function esObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Saca el objeto JSON de la respuesta (tolera ```json ... ``` y texto alrededor). */
export function extraerJson(crudo: string): unknown {
  let t = crudo.trim();
  const cerca = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
  if (cerca) t = cerca[1].trim();
  const ini = t.indexOf('{');
  const fin = t.lastIndexOf('}');
  if (ini === -1 || fin <= ini) throw new Error('No hay un objeto JSON');
  return JSON.parse(t.slice(ini, fin + 1));
}

export function texto(
  v: unknown,
  campo: string,
  max: number,
  obligatorio: boolean,
): string | null {
  if (v === null || v === undefined) {
    if (obligatorio) throw new Error(`${campo} es obligatorio`);
    return null;
  }
  if (typeof v !== 'string') throw new Error(`${campo} debe ser texto`);
  const t = v.trim();
  if (t === '') {
    if (obligatorio) throw new Error(`${campo} no puede estar vacío`);
    return null;
  }
  if (t.length > max) throw new Error(`${campo} pasa de ${max} caracteres`);
  return t;
}

export function numero(
  v: unknown,
  campo: string,
  opts: { max: number; obligatorio: boolean; decimales?: number },
): number | null {
  if (v === null || v === undefined) {
    if (opts.obligatorio) throw new Error(`${campo} es obligatorio`);
    return null;
  }
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new Error(`${campo} debe ser un número`);
  }
  if (!(v > 0)) throw new Error(`${campo} debe ser mayor a 0`);
  if (v > opts.max) throw new Error(`${campo} no puede pasar de ${opts.max}`);
  return redondearA(v, opts.decimales ?? 2);
}

/** Código de barras: solo dígitos (se aceptan espacios y guiones sueltos). */
export function limpiarCodigoBarras(v: string): string | null {
  const t = v.replace(/[\s-]/g, '');
  return /^\d{1,50}$/.test(t) ? t : null;
}

export const MAX_PRESENTACIONES = 20;
const MAX_FACTOR_VENTA = 99999;

/**
 * Valida una presentación de venta que propone el modelo. Un precio ≤ 0 es "no lo
 * dijo" (null); un código con letras es un error (el modelo lo corrige).
 */
export function validarPresentacionVenta(
  v: unknown,
  campo: string,
): PresentacionVenta {
  if (!esObj(v)) throw new Error(`${campo} debe ser un objeto`);
  const descripcion = texto(v.descripcion, `${campo}.descripcion`, 100, true)!;
  const factor = numero(
    v.factor === undefined ? 1 : v.factor,
    `${campo}.factor`,
    {
      max: MAX_FACTOR_VENTA,
      obligatorio: true,
      decimales: 3,
    },
  )!;
  const precio =
    typeof v.precio_venta === 'number' && !(v.precio_venta > 0)
      ? null
      : v.precio_venta;
  const precio_venta = numero(precio, `${campo}.precio_venta`, {
    max: MAX_DINERO,
    obligatorio: false,
  });
  let codigo_barras: string | null = null;
  if (v.codigo_barras !== null && v.codigo_barras !== undefined) {
    if (
      typeof v.codigo_barras !== 'string' &&
      typeof v.codigo_barras !== 'number'
    ) {
      throw new Error(`${campo}.codigo_barras debe ser texto o null`);
    }
    const t = String(v.codigo_barras).trim();
    if (t !== '') {
      codigo_barras = limpiarCodigoBarras(t);
      if (codigo_barras === null) {
        throw new Error(`${campo}.codigo_barras debe tener solo números`);
      }
    }
  }
  return { descripcion, factor, precio_venta, codigo_barras };
}

/**
 * Valida con tipos estrictos la salida del modelo. Un error de forma devuelve
 * `ok: false` (el servicio reintenta una vez con ese mensaje). Una
 * presentación que no existe en el catálogo NO es error: la línea queda "no
 * encontrada" (presentacion_id null) con una advertencia.
 */
export function validarSalidaModelo(
  crudo: string,
  catalogo: CatalogoIds,
): ResultadoValidacion {
  try {
    return validarObjetoModelo(extraerJson(crudo), catalogo);
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : 'Respuesta no válida',
    };
  }
}

/** Lo mismo con el objeto ya leído (los argumentos de `proponer_compra`). */
export function validarObjetoModelo(
  raiz: unknown,
  catalogo: CatalogoIds & { tieneCategoria?(id: number): boolean },
): ResultadoValidacion {
  const advertencias: string[] = [];
  try {
    if (!esObj(raiz)) throw new Error('La respuesta debe ser un objeto JSON');

    const proveedor = texto(raiz.proveedor, 'proveedor', 150, false);

    let origen: OrigenPago | null = null;
    if (raiz.origen_pago !== null && raiz.origen_pago !== undefined) {
      if (
        typeof raiz.origen_pago !== 'string' ||
        !ORIGENES_PAGO.includes(raiz.origen_pago as OrigenPago)
      ) {
        throw new Error(
          'origen_pago debe ser GAVETA, BOVEDA, CREDITO, CAPITAL o null',
        );
      }
      origen = raiz.origen_pago as OrigenPago;
    }

    const lineasCrudas = raiz.lineas ?? [];
    if (!Array.isArray(lineasCrudas))
      throw new Error('lineas debe ser un arreglo');
    const lineas: LineaBorrador[] = lineasCrudas.map((l, i) => {
      const c = `lineas[${i}]`;
      if (!esObj(l)) throw new Error(`${c} debe ser un objeto`);
      const texto_original = texto(
        l.texto_original,
        `${c}.texto_original`,
        200,
        true,
      )!;
      const cantidad = numero(l.cantidad, `${c}.cantidad`, {
        max: MAX_CANTIDAD,
        obligatorio: true,
        decimales: 3,
      })!;
      let total_linea = numero(l.total_linea, `${c}.total_linea`, {
        max: MAX_DINERO,
        obligatorio: false,
      });
      const precio_unitario = numero(
        l.precio_unitario,
        `${c}.precio_unitario`,
        {
          max: MAX_DINERO,
          obligatorio: false,
          decimales: 4,
        },
      );
      if (total_linea === null && precio_unitario !== null) {
        total_linea = redondearA(precio_unitario * cantidad, 2);
      }
      let paquete: PaqueteBorrador | null = null;
      if (l.paquete !== null && l.paquete !== undefined) {
        if (!esObj(l.paquete)) {
          throw new Error(`${c}.paquete debe ser un objeto o null`);
        }
        paquete = {
          descripcion: texto(
            l.paquete.descripcion,
            `${c}.paquete.descripcion`,
            50,
            true,
          )!,
          unidades: numero(l.paquete.unidades, `${c}.paquete.unidades`, {
            max: MAX_UNIDADES_PAQUETE,
            obligatorio: false,
            decimales: 3,
          }),
        };
      }
      let confianza: Confianza = 'media';
      if (l.confianza !== undefined && l.confianza !== null) {
        if (!['alta', 'media', 'baja'].includes(l.confianza as string)) {
          throw new Error(`${c}.confianza debe ser alta, media o baja`);
        }
        confianza = l.confianza as Confianza;
      }
      let presentacion_id: number | null = null;
      if (l.presentacion_id !== null && l.presentacion_id !== undefined) {
        if (
          typeof l.presentacion_id !== 'number' ||
          !Number.isInteger(l.presentacion_id)
        ) {
          throw new Error(`${c}.presentacion_id debe ser un entero o null`);
        }
        if (catalogo.tienePresentacion(l.presentacion_id)) {
          presentacion_id = l.presentacion_id;
        } else {
          advertencias.push(
            `"${texto_original}": el modelo usó una presentación (${l.presentacion_id}) que no existe.`,
          );
          confianza = 'baja';
        }
      }
      return {
        texto_original,
        presentacion_id,
        cantidad,
        paquete,
        total_linea,
        precio_unitario,
        confianza,
      };
    });

    const nuevosCrudos = raiz.productos_nuevos ?? [];
    if (!Array.isArray(nuevosCrudos)) {
      throw new Error('productos_nuevos debe ser un arreglo');
    }
    const productos_nuevos: ProductoNuevoBorrador[] = nuevosCrudos.map(
      (p, i) => {
        const c = `productos_nuevos[${i}]`;
        if (!esObj(p)) throw new Error(`${c} debe ser un objeto`);
        const nombre = texto(p.nombre, `${c}.nombre`, 150, true)!;
        const cantidad = numero(p.cantidad, `${c}.cantidad`, {
          max: MAX_CANTIDAD,
          obligatorio: true,
          decimales: 3,
        })!;
        let total_linea = numero(p.total_linea, `${c}.total_linea`, {
          max: MAX_DINERO,
          obligatorio: false,
        });
        const precio_unitario = numero(
          p.precio_unitario,
          `${c}.precio_unitario`,
          { max: MAX_DINERO, obligatorio: false, decimales: 4 },
        );
        if (total_linea === null && precio_unitario !== null) {
          total_linea = redondearA(precio_unitario * cantidad, 2);
        }
        const precio_venta = numero(
          typeof p.precio_venta === 'number' && !(p.precio_venta > 0)
            ? null
            : p.precio_venta,
          `${c}.precio_venta`,
          { max: MAX_DINERO, obligatorio: false },
        );
        const unidad_venta = texto(
          p.unidad_venta,
          `${c}.unidad_venta`,
          100,
          false,
        );
        const venta = p.presentaciones_venta ?? [];
        if (!Array.isArray(venta) || venta.length > MAX_PRESENTACIONES) {
          throw new Error(
            `${c}.presentaciones_venta debe ser un arreglo de máximo ${MAX_PRESENTACIONES}`,
          );
        }
        const presentaciones_venta: PresentacionVenta[] =
          venta.length > 0
            ? venta.map((v, j) =>
                validarPresentacionVenta(v, `${c}.presentaciones_venta[${j}]`),
              )
            : [
                {
                  descripcion: unidad_venta ?? 'Unidad',
                  factor: 1,
                  precio_venta,
                  codigo_barras: null,
                },
              ];
        let categoria_id: number | null = null;
        if (p.categoria_id !== null && p.categoria_id !== undefined) {
          if (
            typeof p.categoria_id !== 'number' ||
            !Number.isInteger(p.categoria_id)
          ) {
            throw new Error(`${c}.categoria_id debe ser un entero o null`);
          }
          if (catalogo.tieneCategoria?.(p.categoria_id) ?? true) {
            categoria_id = p.categoria_id;
          } else {
            advertencias.push(
              `"${nombre}": el modelo usó una categoría (${p.categoria_id}) que no existe.`,
            );
          }
        }
        return {
          texto_original:
            texto(p.texto_original, `${c}.texto_original`, 200, false) ??
            nombre,
          nombre,
          categoria_id,
          descripcion_presentacion:
            texto(
              p.descripcion_presentacion,
              `${c}.descripcion_presentacion`,
              100,
              false,
            ) ?? 'Unidad',
          // Ausente = 1 (se compra por unidad); null explícito = no dijo cuántas trae.
          factor: numero(p.factor === undefined ? 1 : p.factor, `${c}.factor`, {
            max: MAX_CANTIDAD,
            obligatorio: false,
            decimales: 3,
          }),
          unidad_venta,
          cantidad,
          total_linea,
          precio_venta,
          presentaciones_venta,
        };
      },
    );

    const total_factura = numero(raiz.total_factura, 'total_factura', {
      max: MAX_DINERO,
      obligatorio: false,
    });

    const prCrudas = raiz.preguntas ?? [];
    if (
      !Array.isArray(prCrudas) ||
      prCrudas.some((q) => typeof q !== 'string')
    ) {
      throw new Error('preguntas debe ser un arreglo de textos');
    }
    const preguntas = (prCrudas as string[])
      .map((q) => q.trim())
      .filter((q) => q !== '')
      .slice(0, 5);

    return {
      ok: true,
      borrador: {
        proveedor,
        origen_pago: origen,
        lineas,
        productos_nuevos,
        total_factura,
        preguntas,
      },
      advertencias,
    };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : 'Respuesta no válida',
    };
  }
}

/** Une la interpretación nueva con el borrador anterior (si lo había). */
export function unirBorradores(
  previo: Borrador | null,
  nuevo: Borrador,
): Borrador {
  if (!previo) return nuevo;
  const trajoProductos =
    nuevo.lineas.length > 0 || nuevo.productos_nuevos.length > 0;
  return {
    proveedor: nuevo.proveedor ?? previo.proveedor,
    origen_pago: nuevo.origen_pago ?? previo.origen_pago,
    lineas: trajoProductos ? nuevo.lineas : previo.lineas,
    productos_nuevos: trajoProductos
      ? nuevo.productos_nuevos
      : previo.productos_nuevos,
    total_factura: nuevo.total_factura ?? previo.total_factura,
    preguntas: nuevo.preguntas,
  };
}
