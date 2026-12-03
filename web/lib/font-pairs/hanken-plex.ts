// Hanken Grotesk for headings, IBM Plex Sans for text, IBM Plex Mono for labels
// (SIL OFL).
import { Hanken_Grotesk, IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google";

const display = Hanken_Grotesk({
  subsets: ["latin"],
  variable: "--font-display-face",
  display: "swap",
});

const sans = IBM_Plex_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-sans-face",
  display: "swap",
});

const mono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "600"],
  variable: "--font-mono-face",
  display: "swap",
  preload: false,
});

export const FONT_PAIR = "hanken-plex";
export const fontVariables = [display.variable, sans.variable, mono.variable].join(" ");
