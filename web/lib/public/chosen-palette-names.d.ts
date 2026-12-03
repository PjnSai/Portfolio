// "chosen-palette-names" is not a file. next.config.ts writes the palettes a
// visitor may pick from to generated/palette-names.json and points it there;
// unit tests use palette-names-fallback.json (no picker).
declare module "chosen-palette-names" {
  const options: readonly { id: string; name: string }[];
  export default options;
}
