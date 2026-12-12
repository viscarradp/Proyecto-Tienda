import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Política de Privacidad",
  description:
    "Política de privacidad del sistema interno y bot de WhatsApp de Tienda Karlita.",
};

export default function PrivacidadPage() {
  return (
    <main className="mx-auto max-w-2xl px-6 py-12 text-foreground">
      <article className="space-y-6 rounded-2xl border border-border bg-card p-6 sm:p-8">
        <header className="space-y-1 border-b border-border pb-4">
          <h1 className="text-2xl font-semibold">Política de Privacidad</h1>
          <p className="text-sm text-muted-foreground">
            Tienda Karlita · Sistema interno de gestión y asistente de WhatsApp
          </p>
        </header>

        <section className="space-y-2 text-sm leading-relaxed text-muted-foreground">
          <h2 className="text-base font-medium text-foreground">
            1. Uso exclusivo interno
          </h2>
          <p>
            Esta aplicación y su asistente de WhatsApp («Bot Tienda») son de uso
            exclusivo para la administración interna de Tienda Karlita. Solo
            pueden interactuar los números autorizados por la administración del
            negocio; no está dirigido al público general ni recopila datos
            personales de clientes finales.
          </p>
        </section>

        <section className="space-y-2 text-sm leading-relaxed text-muted-foreground">
          <h2 className="text-base font-medium text-foreground">
            2. Datos que se procesan
          </h2>
          <p>
            Cuando un número autorizado escribe al asistente por WhatsApp, el
            sistema recibe el número de teléfono emisor, el texto del mensaje y
            las fotografías de facturas o productos que la administradora envía
            voluntariamente para registrar compras, productos, gastos o
            consultas de inventario.
          </p>
        </section>

        <section className="space-y-2 text-sm leading-relaxed text-muted-foreground">
          <h2 className="text-base font-medium text-foreground">
            3. Finalidad y proveedores de servicio
          </h2>
          <p>
            Los mensajes y fotografías se utilizan únicamente para interpretar
            operaciones de inventario y administración de la tienda, siempre con
            confirmación manual antes de guardar cambios. Para la interpretación
            de texto e imágenes se emplean servicios de inteligencia artificial
            a través de OpenRouter y la mensajería oficial de WhatsApp Cloud API
            de Meta. Los registros operativos se almacenan en la base de datos
            privada del negocio.
          </p>
        </section>

        <section className="space-y-2 text-sm leading-relaxed text-muted-foreground">
          <h2 className="text-base font-medium text-foreground">
            4. Conservación y eliminación de datos
          </h2>
          <p>
            El historial temporal de conversación del bot se conserva por un
            máximo de 24 horas y puede borrarse en cualquier momento escribiendo{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-foreground">
              /cancelar
            </code>{" "}
            en el chat. Las fotografías enviadas no se almacenan en disco ni en
            la base de datos del sistema. Para solicitar la eliminación de
            registros o revocar el acceso de un número, contacta directamente a
            la administración de Tienda Karlita.
          </p>
        </section>

        <footer className="border-t border-border pt-4 text-xs text-muted-foreground">
          Última actualización: diciembre de 2026.
        </footer>
      </article>
    </main>
  );
}
