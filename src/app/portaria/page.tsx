import { SharedTerminal } from "./shared-terminal";

export const metadata = { title: "Terminal de portaria", robots: { index: false, follow: false } };

/**
 * Terminal partilhado (ADR-0013). Sem sessão pessoal: o acesso vem da credencial do dispositivo
 * guardada neste browser, e cada operador abre o seu turno com o PIN.
 */
export default function SharedTerminalPage() {
  return <SharedTerminal />;
}
