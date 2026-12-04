import { redirect } from "next/navigation";
import { readChallengeCookie } from "@/modules/identity/infrastructure/next-session";
import { VerifyLoginForm } from "../../forms";

export const metadata = { title: "Verificação em dois passos" };

export default async function VerifyLoginPage() {
  if (!(await readChallengeCookie())) redirect("/entrar");
  return <VerifyLoginForm />;
}
