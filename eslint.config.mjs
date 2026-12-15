import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Artefactos gerados e protótipos de referência (não são código do projeto):
    "scripts/dist/**",
    "references/**",
    "backups/**",
    // Worktrees de sessões paralelas (cópias do repositório com o seu próprio lint):
    ".claude/**",
  ]),
]);

export default eslintConfig;
