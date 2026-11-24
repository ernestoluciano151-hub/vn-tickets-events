import { hash, verify } from "@node-rs/argon2";

/**
 * Argon2id (algoritmo por omissão de @node-rs/argon2) com parâmetros OWASP:
 * m=19 MiB, t=2, p=1.
 */
const OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1, outputLen: 32 } as const;

export async function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    // Hash malformado: tratar como credenciais inválidas, sem revelar detalhes.
    return false;
  }
}

/** Hash fixo para igualar o tempo de resposta quando o utilizador não existe. */
let dummyHash: Promise<string> | undefined;
export function getDummyHash(): Promise<string> {
  dummyHash ??= hashPassword("timing-equalizer-not-a-real-password");
  return dummyHash;
}
