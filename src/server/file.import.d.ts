// `import p from "x.mjs" with { type: "file" }`: Bun embeds the file in the compiled binary and the default export is its path.
declare module "*.mjs" {
  const path: string;
  export default path;
}
declare module "*.png" {
  const path: string;
  export default path;
}
