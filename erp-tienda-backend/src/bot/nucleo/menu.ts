import { normalizarTexto } from './alias.service';
import { BotonBot, RespuestaBot } from './contrato';

export type EnCurso =
  | 'compra'
  | 'producto'
  | 'categoria'
  | 'editar_producto'
  | 'gasto'
  | 'abono'
  | 'ajuste';

/** Los títulos de botón de WhatsApp pasan de 20 caracteres y se recortan. */
export const BOTON_REGISTRAR_COMPRA: BotonBot = {
  texto: 'Registrar compra',
  datos: 'menu:compra',
};
export const BOTON_AGREGAR_PRODUCTO: BotonBot = {
  texto: 'Agregar producto',
  datos: 'menu:producto',
};
export const BOTON_AYUDA: BotonBot = { texto: 'Ayuda', datos: 'menu:ayuda' };
export const BOTON_MENU: BotonBot = { texto: 'Menú', datos: 'menu:inicio' };
export const BOTON_SEGUIR: Record<EnCurso, BotonBot> = {
  compra: { texto: 'Seguir con la compra', datos: 'menu:seguir' },
  producto: { texto: 'Seguir con producto', datos: 'menu:seguir' },
  categoria: { texto: 'Seguir con categoría', datos: 'menu:seguir' },
  editar_producto: { texto: 'Seguir con edición', datos: 'menu:seguir' },
  gasto: { texto: 'Seguir con el gasto', datos: 'menu:seguir' },
  abono: { texto: 'Seguir con el abono', datos: 'menu:seguir' },
  ajuste: { texto: 'Seguir con el ajuste', datos: 'menu:seguir' },
};

const TEXTO_EN_CURSO: Record<EnCurso, string> = {
  compra: 'una compra',
  producto: 'un producto',
  categoria: 'una categoría',
  editar_producto: 'una edición de producto',
  gasto: 'un gasto',
  abono: 'un abono a proveedor',
  ajuste: 'un ajuste de inventario',
};

/** Lo que el botón del menú le "dice" al agente, como si ella lo hubiera escrito. */
export const INTENCION_DE_MENU: Record<string, string> = {
  compra: 'Quiero registrar una compra.',
  producto: 'Quiero agregar un nuevo producto.',
  ayuda: '¿Qué puedes hacer? Necesito ayuda.',
};

/**
 * "menú", "inicio", "/start", "/menu" (y texto vacío) dan el menú al instante,
 * sin llamar a la IA. Todo lo demás, incluido "hola", lo atiende el agente.
 */
export function esPedidoDeMenu(texto: string): boolean {
  const crudo = normalizarTexto(texto);
  if (crudo === '') return true;
  const primero = crudo.split(' ')[0].replace(/@\w+$/, '');
  if (primero === '/start' || primero === '/menu') return true;
  const limpio = crudo
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return limpio === 'menu' || limpio === 'inicio';
}

/** El menú. Con algo en curso, el primer botón sigue con eso. */
export function respuestaMenu(
  enCurso: EnCurso | null,
  intro = 'Hola 👋 ¿Qué quieres hacer hoy?',
): RespuestaBot {
  if (!enCurso) {
    return {
      texto: intro,
      botones: [[BOTON_REGISTRAR_COMPRA, BOTON_AGREGAR_PRODUCTO, BOTON_AYUDA]],
    };
  }
  const aMedias = TEXTO_EN_CURSO[enCurso];
  return {
    texto: `${intro}\n\nTienes ${aMedias} a medias.`,
    botones: [
      [
        BOTON_SEGUIR[enCurso],
        enCurso === 'compra' ? BOTON_AGREGAR_PRODUCTO : BOTON_REGISTRAR_COMPRA,
        BOTON_AYUDA,
      ],
    ],
  };
}
