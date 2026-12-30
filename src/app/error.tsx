"use client";

import { Button, EmptyState } from "@/shared/ui/primitives";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  // Só os erros do servidor trazem `digest` e ficam nos registos; os do navegador não chegam lá.
  const loggedOnServer = error instanceof Error && !!error.digest;
  return (
    <main id="conteudo" className="mx-auto max-w-xl px-4 py-24">
      <EmptyState
        title="Ocorreu um erro inesperado"
        description={
          loggedOnServer
            ? "O erro ficou nos registos do servidor. Tente novamente."
            : "A página falhou no navegador. Se tem a tradução automática ligada, desligue-a e tente novamente."
        }
        action={<Button onClick={reset}>Tentar novamente</Button>}
      />
    </main>
  );
}
