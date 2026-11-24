"use client";

import { Button, EmptyState } from "@/shared/ui/primitives";

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main id="conteudo" className="mx-auto max-w-xl px-4 py-24">
      <EmptyState
        title="Ocorreu um erro inesperado"
        description="A equipa técnica foi notificada através dos registos do servidor. Tente novamente."
        action={<Button onClick={reset}>Tentar novamente</Button>}
      />
    </main>
  );
}
