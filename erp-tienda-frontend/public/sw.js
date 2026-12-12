// Service worker mínimo y seguro para Tienda Karlita (PWA instalable).
// Regla crítica del ERP: NUNCA cachea respuestas del backend ni páginas con
// datos de negocio/sesión. Solo cachea el aviso `/offline` y los estáticos
// inmutables de Next (`/_next/static/` e `/icons/`). Si se cae el internet,
// muestra `/offline` con la guía de "Venta del cuaderno".

const CACHE_NAME = "tienda-karlita-v1";
const PRECACHE_URLS = [
  "/offline",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Navegación: siempre red primero; si no hay internet, pantalla /offline.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(async () => {
        const cached = await caches.match("/offline");
        return (
          cached ||
          new Response(
            "Sin conexión a internet. Anota las ventas en el cuaderno y recarga al volver la señal.",
            { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } },
          )
        );
      }),
    );
    return;
  }

  // Estáticos inmutables de Next e íconos: caché primero con respaldo de red.
  if (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/icons/")
  ) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((response) => {
            if (response.ok) {
              const clone = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
            }
            return response;
          }),
      ),
    );
  }
});
