"use client";

import { RefreshCw, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function OfflinePage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-background px-6 py-12 text-center text-foreground">
      <div className="mx-auto flex max-w-md flex-col items-center gap-5 rounded-2xl border border-border bg-card p-8 shadow-sm">
        <div className="flex h-14 w-14 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <WifiOff className="h-7 w-7" />
        </div>

        <div className="space-y-2">
          <h1 className="text-xl font-semibold">Sin conexión a internet</h1>
          <p className="text-sm leading-relaxed text-muted-foreground">
            La tienda necesita internet para guardar ventas y actualizar el
            inventario.
          </p>
        </div>

        <div className="w-full rounded-xl bg-muted/60 p-4 text-left text-sm leading-relaxed text-foreground">
          <p className="font-medium">Qué hacer mientras regresa la señal:</p>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted-foreground">
            <li>Anota cada venta en el cuaderno (hora, productos y monto).</li>
            <li>Recibe el efectivo en la Gaveta normalmente.</li>
            <li>
              Al volver el internet, abre Vender y registra esas ventas con{" "}
              <span className="font-medium text-foreground">
                «Venta del cuaderno»
              </span>
              .
            </li>
          </ol>
        </div>

        <Button
          type="button"
          size="lg"
          className="w-full gap-2"
          onClick={() => window.location.reload()}
        >
          <RefreshCw className="h-4 w-4" />
          Reintentar conexión
        </Button>
      </div>
    </main>
  );
}
