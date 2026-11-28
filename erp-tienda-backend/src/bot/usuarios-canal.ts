/**
 * Interpreta la lista "id:nombreDeUsuario,id2:nombre2" que usan los canales de
 * chat (TELEGRAM_USUARIOS, WHATSAPP_USUARIOS) -> id del canal -> nombre de usuario.
 * `normalizarId` limpia cada id (p. ej. WhatsApp deja solo los dígitos).
 */
export function leerListaUsuarios(
  valor: string | undefined,
  normalizarId: (id: string) => string = (id) => id,
): Map<string, string> {
  const mapa = new Map<string, string>();
  for (const par of (valor ?? '').split(',')) {
    const i = par.indexOf(':');
    if (i < 0) continue;
    const id = normalizarId(par.slice(0, i).trim());
    const nombre = par.slice(i + 1).trim();
    if (id && nombre) mapa.set(id, nombre);
  }
  return mapa;
}
