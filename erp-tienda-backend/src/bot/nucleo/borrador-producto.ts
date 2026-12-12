import { createHash } from 'crypto';
import {
  esObj,
  jsonCanonico,
  limpiarCodigoBarras,
  MAX_PRESENTACIONES,
  Obj,
  PresentacionVenta,
  texto,
  validarPresentacionVenta,
} from './borrador';

export { limpiarCodigoBarras };

/**
 * Propuesta de un producto nuevo (alta por el bot). Lo propone el modelo, pero
 * cada campo se vuelve a validar en código con las mismas reglas que el DTO.
 */
export interface BorradorProducto {
  nombre: string | null;
  /** Solo categorías existentes. null = queda "Por revisar". */
  categoria_id: number | null;
  /** Al menos una; la primera suele ser "Unidad" con factor 1. */
  presentaciones: PresentacionVenta[];
}

export const MAX_NOMBRE_PRODUCTO = 150;
export const MAX_PRESENTACION = 100;
const MAX_PRECIO = 999999.99;

export function productoVacio(): BorradorProducto {
  return { nombre: null, categoria_id: null, presentaciones: [] };
}

/** Sin ningún dato todavía. */
export function productoEstaVacio(b: BorradorProducto): boolean {
  return (
    b.nombre === null &&
    b.categoria_id === null &&
    b.presentaciones.length === 0
  );
}

/** Huella corta (10 hex) del borrador: va en el botón "guardar". */
export function huellaProducto(b: BorradorProducto): string {
  return createHash('sha256')
    .update(jsonCanonico(b))
    .digest('hex')
    .slice(0, 10);
}

/** "sin código", "quítale el código", "no tiene código de barras"… */
export function pideQuitarCodigo(textoNormalizado: string): boolean {
  if (textoNormalizado.length > 60) return false;
  return (
    /\b(sin|quita|quitale|quitar|borra|borrale|borrar|elimina|eliminar)\b.*\bcodigo\b/.test(
      textoNormalizado,
    ) || /\bno (tiene|trae|lleva|hay) codigo\b/.test(textoNormalizado)
  );
}

/** Nombre sin espacios de más. */
export function limpiarNombre(v: string): string {
  return v.replace(/\s+/g, ' ').trim();
}

/**
 * Valida los argumentos de `proponer_producto`. Un error de forma lanza (el
 * modelo recibe el motivo y lo corrige). Una categoría que no existe se pierde
 * con una advertencia ("Por revisar").
 */
export function validarArgsProducto(
  crudo: unknown,
  categoriaValida: (id: number) => boolean,
): { borrador: BorradorProducto; advertencias: string[] } {
  const advertencias: string[] = [];
  if (!esObj(crudo)) throw new Error('Los argumentos deben ser un objeto');
  const p: Obj = crudo;

  const nombreCrudo = texto(p.nombre, 'nombre', 500, false);
  const nombre = nombreCrudo === null ? null : limpiarNombre(nombreCrudo);
  if (nombre !== null && nombre.length > MAX_NOMBRE_PRODUCTO) {
    throw new Error(`nombre pasa de ${MAX_NOMBRE_PRODUCTO} caracteres`);
  }

  let categoria_id: number | null = null;
  if (p.categoria_id !== null && p.categoria_id !== undefined) {
    if (
      typeof p.categoria_id !== 'number' ||
      !Number.isInteger(p.categoria_id)
    ) {
      throw new Error('categoria_id debe ser un entero o null');
    }
    if (categoriaValida(p.categoria_id)) {
      categoria_id = p.categoria_id;
    } else {
      advertencias.push(
        `La categoría ${p.categoria_id} no existe: queda sin categoría ("Por revisar").`,
      );
    }
  }

  const crudas = p.presentaciones ?? [];
  if (!Array.isArray(crudas) || crudas.length > MAX_PRESENTACIONES) {
    throw new Error(
      `presentaciones debe ser un arreglo de máximo ${MAX_PRESENTACIONES}`,
    );
  }
  const presentaciones = crudas.map((v, i) =>
    validarPresentacionVenta(v, `presentaciones[${i}]`),
  );

  return {
    borrador: { nombre, categoria_id, presentaciones },
    advertencias,
  };
}

/** Lo que el DTO validaría al guardar. Devuelve el motivo si no pasa. */
export function validarDatosProducto(b: BorradorProducto): string | null {
  if (b.nombre === null || limpiarNombre(b.nombre) === '') {
    return 'Falta el nombre del producto.';
  }
  if (limpiarNombre(b.nombre).length > MAX_NOMBRE_PRODUCTO) {
    return `El nombre no puede pasar de ${MAX_NOMBRE_PRODUCTO} caracteres.`;
  }
  if (b.presentaciones.length === 0) {
    return 'Falta al menos una presentación de venta.';
  }
  const codigos = new Set<string>();
  for (const p of b.presentaciones) {
    if (
      p.descripcion.trim() === '' ||
      p.descripcion.length > MAX_PRESENTACION
    ) {
      return `La presentación no puede estar vacía ni pasar de ${MAX_PRESENTACION} caracteres.`;
    }
    if (!(p.factor > 0))
      return 'El factor de una presentación debe ser mayor a 0.';
    if (p.precio_venta === null || !(p.precio_venta > 0)) {
      return 'El precio debe ser mayor que $0.';
    }
    if (p.precio_venta > MAX_PRECIO) {
      return `El precio no puede pasar de $${MAX_PRECIO.toFixed(2)}.`;
    }
    if (Math.round(p.precio_venta * 100) / 100 !== p.precio_venta) {
      return 'El precio debe tener máximo 2 decimales.';
    }
    if (p.codigo_barras !== null) {
      if (limpiarCodigoBarras(p.codigo_barras) === null) {
        return 'El código de barras debe tener solo números.';
      }
      if (codigos.has(p.codigo_barras)) {
        return 'El mismo código de barras está en dos presentaciones.';
      }
      codigos.add(p.codigo_barras);
    }
  }
  return null;
}
