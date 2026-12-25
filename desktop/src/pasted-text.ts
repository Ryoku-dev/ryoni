// A long paste travels inside the message between these tags. The composer and the transcript
// draw it as a chip, the model reads it whole and can tell it from what the owner typed.
const open = "<pasted-text>\n", close = "\n</pasted-text>";
const block = /<pasted-text>\n([\s\S]*?)\n<\/pasted-text>/g;

export const wrapPaste = (text: string) => open + text + close;

/** Long enough to bury the draft. Text that holds the tags itself stays as it is, so a chip always ends where it should. */
export function foldsPaste(text: string) {
  if (text.includes("<pasted-text>") || text.includes("</pasted-text>") || !text.trim()) return false;
  return text.length > 1500 || (text.match(/\n/g)?.length ?? 0) >= 15;
}

/** The message in order: typed text as strings, each folded paste as its own entry. */
export function pasteParts(text: string) {
  const parts: (string | { paste: string })[] = [];
  let at = 0;
  for (const match of text.matchAll(block)) {
    if (match.index > at) parts.push(text.slice(at, match.index));
    parts.push({ paste: match[1] });
    at = match.index + match[0].length;
  }
  if (at < text.length || !parts.length) parts.push(text.slice(at));
  return parts;
}

/** What a chip says: the first line that holds something, and how much there is. */
export function pasteSummary(text: string) {
  const lines = (text.match(/\n/g)?.length ?? 0) + 1;
  const first = text.split("\n").find(line => line.trim())?.trim() ?? "";
  return { first: first.length > 60 ? first.slice(0, 60).trimEnd() + "…" : first,
    size: lines > 1 ? `${lines.toLocaleString()} lines` : `${text.length.toLocaleString()} characters` };
}

/** The words the owner typed around their pastes, for a title or a one-line preview. */
export const typedText = (text: string) => text.replace(block, " ").replace(/[ \t]{2,}/g, " ").trim();
