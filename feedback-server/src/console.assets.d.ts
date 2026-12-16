// The built console files are imported as text (`with { type: "text" }`), so Bun inlines them into the compiled binary.
// (bun-types already declares `*.html`, as an HTMLBundle; console.route.ts casts that import to the string it is with a text import.)
declare module "*/app.js" {
  const content: string;
  export default content;
}
declare module "*/app.css" {
  const content: string;
  export default content;
}
