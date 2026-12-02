import type { Metadata } from "next";
import { RootDocument } from "@/components/public/RootDocument";
import { siteOrigin } from "@/lib/seo";
import { loadSite } from "@/lib/site";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(siteOrigin()),
  title: "Pujan Shahi",
};

// Every page is built ahead of time. The document is in RootDocument, which the
// 404 page (app/global-not-found.tsx) shares.
export default async function RootLayout({ children }: LayoutProps<"/">) {
  return <RootDocument site={await loadSite()}>{children}</RootDocument>;
}
