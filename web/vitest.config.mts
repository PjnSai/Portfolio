import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
      "chosen-font-pair": fileURLToPath(new URL("./lib/font-pairs/default.ts", import.meta.url)),
      "chosen-palette-names": fileURLToPath(new URL("./lib/public/palette-names-fallback.json", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    // The Cloudflare Worker has no package of its own; its tests run here.
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx", "../worker/tests/**/*.test.ts"],
  },
});
