import { ShieldX } from "lucide-react";
import { ButtonLink, EmptyState } from "@/shared/ui/primitives";

export const metadata = { title: "Sem permissão" };

export default function NoPermissionPage() {
  return (
    <EmptyState
      icon={<ShieldX className="h-8 w-8" />}
      title="Não tem permissão para aceder a esta área"
      description="Peça ao organizador da sua organização para rever o seu papel."
      action={<ButtonLink href="/app" variant="secondary">Voltar</ButtonLink>}
    />
  );
}
