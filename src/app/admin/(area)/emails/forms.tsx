"use client";

import { Loader2, RotateCcw } from "lucide-react";
import { useActionState } from "react";
import { initialActionState } from "@/shared/application/action-state";
import { Alert, Button } from "@/shared/ui/primitives";
import { retryEmailAction } from "./actions";

export function RetryEmailButton({ emailId }: { emailId: string }) {
  const [state, action, pending] = useActionState(retryEmailAction, initialActionState);
  return (
    <form action={action} className="space-y-3">
      {state.message && <Alert tone="danger">{state.message}</Alert>}
      <input type="hidden" name="emailId" value={emailId} />
      <Button type="submit" variant="secondary" disabled={pending}>
        {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <RotateCcw className="h-4 w-4" aria-hidden />}
        Voltar a enviar
      </Button>
    </form>
  );
}
