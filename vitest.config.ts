import { defineConfig } from "vitest/config";

// Tests live in tests/ at the project root (vite.config.ts points the web build at web/).
export default defineConfig({
  root: ".",
  test: { include: ["tests/**/*.test.ts"], environment: "node" },
});
