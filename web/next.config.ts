import type { NextConfig } from "next";
import { apiOrigin } from "./lib/api-base";
import { lookFrom } from "./lib/public/look";
import { privacyEmailFrom } from "./lib/public/privacy-email";
import { siteKeyFrom } from "./lib/public/turnstile-key";
import { siteOrigin } from "./lib/seo";
import { loadSite } from "./lib/site";

// Fails the build at once, with the reason, if SITE_ORIGIN is missing on Pages
// or is not a plain origin.
siteOrigin(process.env);

// A static export for Cloudflare Pages: no server, no middleware, no route
// handlers. scripts/check-export.ts fails the build if any server output appears.
//
// The font pair is chosen here, before anything is compiled: "chosen-font-pair"
// is an alias for the one module the published settings name, so the files of
// the other pairs are never downloaded, built or listed in a page. app/layout.tsx
// reads the settings again and refuses to build if they no longer agree.
export default async function config(): Promise<NextConfig> {
  const pair = lookFrom((await loadSite()).settings).font_pair;
  return {
    output: "export",
    images: { unoptimized: true },
    experimental: { globalNotFound: true },
    env: {
      NEXT_PUBLIC_API_BASE_URL: apiOrigin(process.env.API_BASE_URL),
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: siteKeyFrom(process.env),
      NEXT_PUBLIC_PRIVACY_EMAIL: privacyEmailFrom(process.env),
    },
    turbopack: {
      resolveAlias: { "chosen-font-pair": `./lib/font-pairs/${pair}.ts` },
      rules: {
        "*.css": {
          loaders: ["@tailwindcss/turbopack"],
          as: "*.css",
        },
      },
    },
  };
}
