// Fraunces for headings, Geist for text, Geist Mono for labels (all SIL OFL,
// downloaded while building like the default pair).
import { Fraunces, Geist, Geist_Mono } from "next/font/google";

const display = Fraunces({
  subsets: ["latin"],
  variable: "--font-display-face",
  display: "swap",
});

const sans = Geist({
  subsets: ["latin"],
  variable: "--font-sans-face",
  display: "swap",
});

const mono = Geist_Mono({
  subsets: ["latin"],
  variable: "--font-mono-face",
  display: "swap",
  preload: false,
});

export const FONT_PAIR = "fraunces-geist";
export const fontVariables = [display.variable, sans.variable, mono.variable].join(" ");
