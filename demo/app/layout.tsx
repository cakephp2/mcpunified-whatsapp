import type { ReactNode } from "react";
import "./globals.css";

export const metadata = { title: "mcpunified-whatsapp demo", description: "WhatsApp Business admin: demo with invented data" };
export const viewport = { width: "device-width", initialScale: 1 };

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
