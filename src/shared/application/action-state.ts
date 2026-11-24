/** Estado devolvido por Server Actions usadas com useActionState (seguro para o cliente). */
export interface ActionState {
  ok?: boolean;
  message?: string;
  fieldErrors?: Record<string, string>;
  /** Valores submetidos, para repor o formulário após erro (nunca passwords). */
  values?: Record<string, string>;
}

export const initialActionState: ActionState = {};
