import { fileURLToPath } from "node:url";
import tailwind from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  // KaTeX lists each font in three formats. This window reads woff2, and the Hub package has a file limit (release/audit.mjs).
  plugins: [tailwind(), { name: "katex-woff2", enforce: "pre", transform: (code, id) => id.endsWith("katex.min.css")
    ? code.replace(/,url\([^)]*\.(?:woff|ttf)\) format\("[^"]*"\)/g, "") : undefined }],
  resolve: { alias: { "~": fileURLToPath(new URL("./src", import.meta.url)) } },
});
