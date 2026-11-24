import { execFileSync } from "node:child_process";
import { testDatabaseUrl } from "./load-env";

/** Aplica as migrations à base de dados de testes (nunca à de desenvolvimento/produção). */
export default function setup(): void {
  const url = testDatabaseUrl();
  execFileSync("npx", ["prisma", "migrate", "deploy"], {
    env: { ...process.env, DATABASE_URL: url },
    stdio: "pipe",
  });
}
