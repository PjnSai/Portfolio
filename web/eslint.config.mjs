import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Public pages link with plain <a>: each page is a full static document, so
  // the nav script runs once per page and nothing is prefetched.
  {
    files: ["app/(site)/**", "app/global-not-found.tsx", "components/public/**"],
    rules: { "@next/next/no-html-link-for-pages": "off" },
  },
  // The document the root layout and the 404 page share. The rule is written
  // for the Pages Router; in app/layout.tsx it never applied.
  {
    files: ["components/public/RootDocument.tsx"],
    rules: { "@next/next/no-head-element": "off" },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
