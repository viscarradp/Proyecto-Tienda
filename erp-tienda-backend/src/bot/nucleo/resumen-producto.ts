import { BorradorProducto, huellaProducto } from './borrador-producto';
import { Catalogo } from './catalogo';
import { BotonBot, RespuestaBot } from './contrato';
import {
  BOTON_CANCELAR,
  BOTON_QUITAR_CODIGO,
  dinero,
  recortar,
} from './resumen';

export { BOTON_QUITAR_CODIGO };

export interface EvaluacionProducto {
  /** Obligatorios que faltan, en palabras de tienda. */
  faltantes: string[];
  /** Opcionales que todavía no dio. */
  opcionales: string[];
  avisos: string[];
  /** Conflictos reales (código repetido): impiden guardar. */
  conflictos: string[];
  completo: boolean;
}

/** Mensaje del servicio de productos cuando el código ya existe. */
export const mensajeCodigoRepetido = (producto: string) =>
  `Ese código de barras ya es de «${producto}»`;

export function evaluarProducto(
  b: BorradorProducto,
  cat: Catalogo,
): EvaluacionProducto {
  const faltantes: string[] = [];
  const opcionales: string[] = [];
  const avisos: string[] = [];
  const conflictos: string[] = [];

  if (b.nombre === null) faltantes.push('¿Cómo se llama el producto?');
  if (b.presentaciones.length === 0) {
    faltantes.push(
      '¿Cómo lo vendes y a qué precio? (por ejemplo, unidad a $0.75)',
    );
  }
  for (const p of b.presentaciones) {
    if (p.precio_venta === null) {
      faltantes.push(
        b.presentaciones.length === 1
          ? '¿A qué precio lo vendes?'
          : `¿A qué precio vendes «${p.descripcion}»?`,
      );
    }
  }

  if (
    b.presentaciones.length > 0 &&
    b.presentaciones.every((p) => !p.codigo_barras)
  ) {
    opcionales.push('el código de barras');
  }
  if (b.categoria_id === null) opcionales.push('la categoría');
  if (b.presentaciones.length === 1) {
    opcionales.push('otra presentación (por ejemplo, paquete de 3)');
  }

  const vistos = new Set<string>();
  for (const p of b.presentaciones) {
    if (p.codigo_barras === null) continue;
    const dueno = cat.porCodigo(p.codigo_barras);
    if (dueno) conflictos.push(mensajeCodigoRepetido(dueno.producto));
    else if (vistos.has(p.codigo_barras)) {
      conflictos.push('El mismo código de barras está en dos presentaciones');
    }
    vistos.add(p.codigo_barras);
  }

  if (b.nombre !== null) {
    const iguales = cat.porNombre(b.nombre);
    if (iguales.length > 0) {
      const ref = iguales.find((p) => p.factor === 1) ?? iguales[0];
      avisos.push(
        `Ya tienes «${ref.producto}» a ${dinero(ref.precio)}; si es otro, guárdalo igual.`,
      );
    }
  }

  return {
    faltantes,
    opcionales,
    avisos,
    conflictos,
    completo: faltantes.length === 0 && conflictos.length === 0,
  };
}

/** Resumen del producto: lo que entendí, lo que falta y los botones. */
export function respuestaProducto(
  b: BorradorProducto,
  cat: Catalogo,
): RespuestaBot {
  const ev = evaluarProducto(b, cat);
  const partes: string[] = ['Esto entendí del producto:', ''];
  partes.push(`- Nombre: ${b.nombre ?? '(falta)'}`);
  const nombreCategoria =
    b.categoria_id !== null ? cat.nombreCategoria(b.categoria_id) : null;
  partes.push(
    `- Categoría: ${nombreCategoria ?? 'sin categoría (queda en «Por revisar»)'}`,
  );
  if (b.presentaciones.length === 0) {
    partes.push('- Presentaciones: (falta)');
  }
  for (const p of b.presentaciones) {
    const trae = p.factor !== 1 ? ` (${p.factor} unidades)` : '';
    const codigo = p.codigo_barras ? ` · código ${p.codigo_barras}` : '';
    partes.push(
      `- Se vende: ${p.descripcion}${trae} a ${p.precio_venta !== null ? dinero(p.precio_venta) : '(falta el precio)'}${codigo}`,
    );
  }

  for (const a of ev.avisos) partes.push('', a);
  for (const c of ev.conflictos) {
    partes.push('', `${c}. Dime otro código o toca «Quitar el código».`);
  }
  if (ev.faltantes.length > 0) {
    partes.push('', 'Me falta:', ...ev.faltantes.map((q) => `- ${q}`));
  }
  if (ev.opcionales.length > 0 && ev.conflictos.length === 0) {
    partes.push('', `Si lo tienes, también: ${ev.opcionales.join(', ')}.`);
  }
  if (ev.completo) {
    partes.push('', '¿Lo guardo? Si algo está mal, escríbeme qué cambiar.');
  } else if (ev.faltantes.length > 0) {
    partes.push('', 'Escríbeme la respuesta o corrige lo que esté mal.');
  }

  let botones: BotonBot[][];
  if (ev.completo) {
    botones = [
      [
        { texto: 'Sí, guardar', datos: `guardarp:${huellaProducto(b)}` },
        BOTON_CANCELAR,
      ],
    ];
  } else if (ev.conflictos.length > 0) {
    botones = [[BOTON_QUITAR_CODIGO, BOTON_CANCELAR]];
  } else {
    botones = [[BOTON_CANCELAR]];
  }
  return { texto: recortar(partes.join('\n')), botones };
}
