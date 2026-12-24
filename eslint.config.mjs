import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // Um `bind` feito durante o render cria uma ação nova a cada tentativa. Num envio sem JavaScript o
      // React suspende à espera dos argumentos ligados e volta a renderizar para sempre: um só POST
      // ocupa um núcleo do servidor até ao reinício (ADR-0022).
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.name='useActionState'] > CallExpression[callee.property.name='bind']",
          message: "Não usar .bind() dentro de useActionState: passar os identificadores em campos escondidos do formulário.",
        },
      ],
    },
  },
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
