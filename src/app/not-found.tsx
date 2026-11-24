import { ButtonLink, EmptyState } from "@/shared/ui/primitives";

export default function NotFound() {
  return (
    <main id="conteudo" className="mx-auto max-w-xl px-4 py-24">
      <EmptyState
        title="Página não encontrada"
        description="O endereço pode estar incorreto ou o conteúdo já não está disponível."
        action={<ButtonLink href="/">Ir para a página inicial</ButtonLink>}
      />
    </main>
  );
}
