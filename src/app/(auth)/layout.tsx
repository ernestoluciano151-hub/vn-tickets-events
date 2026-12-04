import Link from "next/link";
import { redirect } from "next/navigation";
import { homePathFor } from "@/modules/identity/application/sessions";
import { getAccountContext } from "@/modules/identity/infrastructure/next-session";
import { BrandMark } from "@/shared/ui/primitives";

export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const account = await getAccountContext();
  if (account) redirect(homePathFor(account));
  return (
    <div className="relative grid min-h-dvh place-items-center overflow-hidden bg-surface px-4 py-10">
      <div className="pointer-events-none absolute -left-40 -top-40 h-[30rem] w-[30rem] rounded-full bg-brand/15 blur-3xl" aria-hidden />
      <div className="pointer-events-none absolute -bottom-40 -right-20 h-96 w-96 rounded-full bg-cyan/20 blur-3xl" aria-hidden />
      <main id="conteudo" className="relative w-full max-w-md">
        <Link href="/" className="mb-6 inline-block" aria-label="VN TICKETS — página inicial">
          <BrandMark />
        </Link>
        {children}
      </main>
    </div>
  );
}
