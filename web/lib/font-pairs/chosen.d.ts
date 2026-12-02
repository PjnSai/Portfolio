// "chosen-font-pair" is not a file. next.config.ts points it at the one pair
// module the published settings name, so the other pairs are never built.
declare module "chosen-font-pair" {
  export const FONT_PAIR: string;
  export const fontVariables: string;
}
