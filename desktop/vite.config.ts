import { fileURLToPath } from "node:url";
import tailwind from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  // KaTeX lists each font in three formats. This window reads woff2, and the Hub package has a file limit (release/audit.mjs).
  plugins: [tailwind(), { name: "katex-woff2", enforce: "pre", transform: (code, id) => id.endsWith("katex.min.css")
    ? code.replace(/,url\([^)]*\.(?:woff|ttf)\) format\("[^"]*"\)/g, "") : undefined },
    // ask.html is Oni Vision's small window. The tests build one component as a library, which allows no pages.
    { name: "pages", config: ({ build }) => build?.lib ? undefined
      : { build: { rollupOptions: { input: ["index.html", "ask.html"].map(page => fileURLToPath(new URL(page, import.meta.url))) } } } }],
  resolve: { alias: { "~": fileURLToPath(new URL("./src", import.meta.url)) } },
});
