// `register.js` is the mod's source, imported as text (`with { type: "text" }`) so Bun embeds it in the binary.
// This declaration shadows the .js file for TypeScript, which would otherwise type it as a module without a default.
declare const text: string;
export default text;
