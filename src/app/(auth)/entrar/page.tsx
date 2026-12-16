import { LoginForm } from "../forms";

export const metadata = { title: "Entrar" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ recuperada?: string }> }) {
  const { recuperada } = await searchParams;
  const notice = recuperada === "1" ? "Password alterada. Entre com a nova password." : undefined;
  return <LoginForm notice={notice} />;
}
