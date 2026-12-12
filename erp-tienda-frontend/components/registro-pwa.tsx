"use client";

import { useEffect } from "react";

/**
 * Registra el service worker en navegadores compatibles (HTTPS o localhost)
 * para habilitar la instalación como PWA y el aviso amable sin conexión.
 */
export function RegistroPwa() {
  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
      return;
    }
    navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .catch(() => {
        // En desarrollo por IP sin HTTPS los navegadores omiten el SW; no es error.
      });
  }, []);

  return null;
}
