// `Math.floor` has the shape of a file name, so a name with no folder counts only with an ending files really have.
const fileEnding = /\.(?:[cm]?[jt]sx?|json[c5l]?|md|mdx|txt|csv|tsv|log|ya?ml|toml|ini|conf|cfg|env|lock|html?|css|s[ac]ss|svg|png|jpe?g|gif|webp|avif|ico|pdf|docx?|xlsx?|pptx?|od[tsp]|epub|zip|tar|t?gz|xz|7z|mp[34]|m4a|wav|ogg|flac|webm|mov|mkv|py|ipynb|rb|rs|go|java|kt|swift|c|h|cc|cpp|hpp|cs|php|lua|sh|bash|zsh|fish|qml|vue|svelte|sql|db|sqlite|xml|tex|nix|diff|patch|service|desktop|iso|ttf|otf|woff2?|ics|eml)$/i;

/** A code block that holds one file path and nothing else: what a search answer hands back. */
export function foundPath(text: string): string | undefined {
  const path = text.trim();
  if (!path || path.length > 1024 || /[\s"'`<>|*?]/.test(path) || /[\p{Cc}\p{Cf}]/u.test(path)) return;
  if (!/^(?:\/|\.\.?\/|[\w.-]+\/)/.test(path) && !(/^[\w-]+(?:\.[\w-]+)+$/.test(path) && fileEnding.test(path))) return;
  return /(?:^|\/)[^/]+\.[A-Za-z0-9]{1,12}$/.test(path) ? path : undefined;
}

const extensions: Record<string, string> = { javascript: "js", typescript: "ts", python: "py", bash: "sh", shell: "sh", zsh: "sh", console: "sh", markdown: "md", rust: "rs", golang: "go",
  "c++": "cpp", kotlin: "kt", ruby: "rb", yml: "yaml", text: "txt", plaintext: "txt", patch: "diff", htm: "html", csharp: "cs", "c#": "cs", powershell: "ps1", latex: "tex" };
/** The name a code block gets when it is saved as a file, from the language its fence names. */
export function codeFileName(language?: string) {
  const name = (language ?? "").trim().toLowerCase();
  if (name === "dockerfile" || name === "makefile") return name[0]!.toUpperCase() + name.slice(1);
  return `code.${extensions[name] ?? (/^[a-z0-9]{1,8}$/.test(name) ? name : "txt")}`;
}
