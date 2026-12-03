// Schibsted Grotesk for headings and text, JetBrains Mono for labels (SIL OFL).
// The grotesk is declared twice, once per variable the stylesheet reads; both
// point at the same file.
import { JetBrains_Mono, Schibsted_Grotesk } from "next/font/google";

const display = Schibsted_Grotesk({
  subsets: ["latin"],
  variable: "--font-display-face",
  display: "swap",
});

const sans = Schibsted_Grotesk({
  subsets: ["latin"],
  variable: "--font-sans-face",
  display: "swap",
});

const mono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-mono-face",
  display: "swap",
  preload: false,
});

export const FONT_PAIR = "schibsted-jetbrains";
export const fontVariables = [display.variable, sans.variable, mono.variable].join(" ");
