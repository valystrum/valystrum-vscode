import js from "@eslint/js";
import tseslint from "typescript-eslint";

const noShell = { paths: [
  { name: "child_process", message: "The extension runs no program (plan X5)." },
  { name: "node:child_process", message: "The extension runs no program (plan X5)." },
  { name: "vm", message: "No code is evaluated." },
  { name: "node:vm", message: "No code is evaluated." },
] };

export default tseslint.config(
  { ignores: ["dist/**", "sign-in/dist/**", "dist-test/**", "dist-vsix/**", ".vscode-test/**", "node_modules/**", "scripts/*.mjs"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none" }],
      "@typescript-eslint/no-explicit-any": "error",
      "no-restricted-imports": ["error", noShell],
      "no-control-regex": "off",
    },
  },
  {
    // The shared module is for other editors too (a JetBrains plugin wraps it): no `vscode`, no file or network side doors but fetch.
    files: ["src/core/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", { paths: [...noShell.paths, { name: "vscode", message: "src/core has no editor imports." }], patterns: [{ group: ["**/vscode/**"], message: "src/core has no editor imports." }] }],
    },
  },
  {
    // Tests may start a stub server and a browser-less editor; they run no shell either.
    files: ["test/**/*.ts"],
    rules: { "@typescript-eslint/no-non-null-assertion": "off" },
  },
);
