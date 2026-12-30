import type { Metadata, Viewport } from "next";
import { Inter, Plus_Jakarta_Sans } from "next/font/google";
import { headers } from "next/headers";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const jakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  variable: "--font-jakarta",
  display: "swap",
});

export const metadata: Metadata = {
  title: { default: "VN TICKETS & EVENTS", template: "%s · VN TICKETS" },
  description: "Bilhética, credenciação e check-in para eventos em Angola e Portugal.",
  // O tradutor do navegador troca os nós de texto e o React falha na atualização seguinte
  // (NotFoundError em insertBefore/removeChild): a página cai no ecrã de erro.
  other: { google: "notranslate" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0f172a",
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // Ler headers torna todas as páginas dinâmicas — necessário para a CSP com nonce.
  await headers();
  return (
    <html lang="pt-PT" translate="no" className={`${inter.variable} ${jakarta.variable}`}>
      <body className="min-h-dvh">
        <a
          href="#conteudo"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:shadow-lg"
        >
          Saltar para o conteúdo
        </a>
        {children}
      </body>
    </html>
  );
}
