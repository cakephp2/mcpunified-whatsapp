"use client";
// The whole integration on the browser side: one component and its config.
import { useMemo } from "react";
import { Languages } from "lucide-react";
import { StepUpHost, WhatsAppAdmin, askStepUp, type WaUiConfig } from "mcpunified-whatsapp/ui";

function Mark() {
  return <svg viewBox="0 0 48 48" width="56" height="56" aria-hidden><rect width="48" height="48" rx="12" fill="#1F4E79" /><path d="M14 33 24 13l10 20h-5l-5-10-5 10z" fill="#fff" /></svg>;
}

export function Demo({ locale }: { locale: "en" | "ar" }) {
  const config = useMemo<WaUiConfig>(() => ({
    basePath: "/api/wa",
    locale,
    timezone: "Europe/London",
    brand: { name: "Northwind", color: "#1F4E79", logo: <Mark />, contactWord: locale === "ar" ? "عميل" : "customer", contactWordPlural: locale === "ar" ? "عملاء" : "customers" },
    onStepUp: askStepUp,
  }), [locale]);
  return (
    <div className="flex h-dvh flex-col">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-black/10 bg-white px-4 text-[14px]">
        <strong>Northwind admin</strong><span className="text-black/50 max-sm:hidden">demo · invented data · nothing is sent</span>
        <a href={locale === "ar" ? "?" : "?lang=ar"} className="ms-auto inline-flex h-8 items-center gap-1.5 rounded-full bg-black/5 px-3 font-medium hover:bg-black/10"><Languages size={15} />{locale === "ar" ? "English" : "العربية"}</a>
      </header>
      <main className="min-h-0 flex-1"><WhatsAppAdmin config={config} /></main>
      {/* The second factor of the demo: any 6 digits pass. A real app sends and checks a code. */}
      <StepUpHost send={async () => ({ ok: true, to: "admin@example.com" })} verify={async (code) => (/^\d{6}$/.test(code) ? { ok: true } : { ok: false, error: "Type the 6 digits." })} hint="Demo: any 6 digits work." />
    </div>
  );
}
