import { open } from "node:fs/promises";

export const secretLike = new RegExp([
  /(?:secret|password|token|api[_ -]?key|authorization)["']?\s*[:=]\s*\S+/, /sk-[\w-]{12,}/, /gh[pousr]_\w{12,}/, /github_pat_\w{12,}/, /A[KS]IA[A-Z0-9]{16}/, /-----BEGIN/,
  // Stripe, Slack, Google, GitLab, npm, Hugging Face, Groq, SendGrid, Shopify, DigitalOcean, Docker, PyPI, Tailscale and Telegram, then signed web tokens and a login inside an address.
  /\b(?:[sr]k_(?:live|test)|whsec)_\w{8,}/, /\bxox[a-z]-[\w-]{8,}/, /\bxapp-[\w-]{8,}/, /\bAIza[\w-]{30,}/, /\bya29\.[\w-]{12,}/, /\bgl[a-z]{2,5}-[\w-]{16,}/, /\bnpm_\w{20,}/, /\bhf_\w{16,}/, /\bgsk_\w{16,}/,
  /\bSG\.[\w-]{12,}\.[\w-]{12,}/, /\bshp(?:at|ca|pa|ss)_\w{16,}/, /\bdo[opr]_v1_\w{16,}/, /\bdckr_pat_[\w-]{12,}/, /\bpypi-[\w-]{16,}/, /\btskey-[\w-]{12,}/, /\b\d{8,10}:[\w-]{35}\b/, /\beyJ[\w-]{8,}\.[\w-]{8,}/,
  /:\/\/[^\s/:@]+:[^\s/@]{3,}@/,
].map(part => part.source).join("|"), "i");

const label = "(?:pass(?:word|phrase|code)s?|pass ?wort|kennwort|contraseñas?|senhas?|mots? de passe|парол[ья]|pwd|pw|(?:secret|api|access|private|auth|bearer|recovery|license|licence|encryption)[ _-]?(?:keys?|tokens?|codes?)|パスワード|密码|密碼)";
const loose = "(?:tokens?|keys?|secrets?|pins?|credentials?|logins?|2fa(?: codes?)?|codes?)";
const link = "(?:['’]s\\b(?:\\s*:)?|\\s+(?:is|was|are|ist|lautet|es|est|é|è|это)(?:\\s+(?:now|still|currently|jetzt|ahora))?(?![\\p{L}\\p{N}])(?:\\s*:)?|\\s+(?:changed|set|reset|updated)\\s+to(?=\\s)|\\s*[:=]|\\s*は|\\s*是)";
// "The password for the shop", "the key we use": what stands between the name and the value.
const about = "(?:\\s+(?:for|of|to|on|in|at|we|i|you|that|für|von|de|del|da|do|du|para|pour)(?:\\s+[^\\s.!?\\n:=]+){1,5}?)?(?:\\s+(?:has been|was|is))?";
// "The password is required" and "is wrong" say nothing worth hiding. Anything else after "is" may be the value.
const plainWord = "(?:required|needed|wrong|incorrect|invalid|expired|missing|empty|optional|hidden|not|too|never|always|only|also|being|stored|saved|kept|hashed|encrypted|checked|asked|sent|shown|reset|changed|manager|field|prompt|page|form|policy|protected|in|on|at|from|for|by)(?![\\p{L}\\p{N}_-])";
const quote = "[\"'`“”„«]?";
// A key or a code is an everyday word, so its value has to look like one: a digit in it, or very long.
const odd = "(?=[^\\s\"'`”»]*\\d)[^\\s\"'`”»]{4,}|[\\w+/=-]{24,}";
const start = "(?<![\\p{L}\\p{N}_])";
// Letters and digits in one word, such as Tulip-4471, and digits said one by one.
const mixed = "(?=[^\\s\"'`”»]*\\d)(?=[^\\s\"'`”»]*\\p{L})[^\\s\"'`”»]{6,}";
const digit = "(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)", spelled = `${digit}(?:[ ,-]+${digit}){2,}`;
const spoken = [
  // "The pass for the vault: tulips". "The tests pass" is no password, so the word needs an owner in front.
  `(?<=(?<![\\p{L}])(?:the|my|our|your|her|his|staging|admin|wi-?fi|vault|login|server)\\s)pass${about}${link}\\s*${quote}(?!${plainWord})([^\\s"'\`”»]+)`,
  `${start}pass\\s+${quote}(${mixed})`,
  `${start}(?:pw|pwd)\\s+${quote}(?!${plainWord})([^\\s"'\`”»]+)`,
  // A name and a password with a slash between them, a code read out, and one that opens something.
  `${start}(?:logins?|credentials?)${about}(?:${link})?\\s+(?!(?:page|screen|form|button|flow|link|and|or)(?![\\p{L}]))[^\\s/]+\\s*/\\s*([^\\s"'\`”»]+)`,
  `${start}${loose}${about}${link}\\s*${quote}(${spelled})`,
  `${start}(?:log|sign)(?:ged|ging)?\\s?(?:in|on)(?:to)?\\b[^\\n]{0,60}?\\s(?:with|as|using)\\s+${quote}(${mixed})`,
  `${start}(?:use|with|enter|type|try)\\s+${quote}(${mixed})["'\`”»]?\\s+(?:to|for)\\s+(?:get in|log|sign|unlock|access|enter|open)`,
  `${start}(?:passport|id card|identity card|social security|ssn|personalausweis|dni|tax id)(?:\\s+(?:number|no\\.?|nr\\.?))?(?:${link})?\\s*(${odd})`,
  // Card numbers and bank accounts, with or without spaces.
  "(?<![\\w.-])(\\d(?:[ -]?\\d){12,18})(?![\\w-]|\\.\\d)",
  "(?<![\\p{L}\\p{N}])([A-Z]{2}\\d{2}(?: ?[A-Z\\d]{4}){3,7}(?: ?[A-Z\\d]{1,3})?)(?![\\p{L}\\p{N}])",
  `${start}${label}${about}${link}\\s*${quote}(?!${plainWord})([^\\s"'\`”»]+)`,
  `${start}${loose}${about}${link}\\s*${quote}(${odd})`,
  `${start}(?:logins?|credentials?)\\b[^\\n]{0,60}?\\s/\\s(${odd})`,
  `${start}(?:chang|set|reset|updat)\\p{L}*\\s+(?:the|my|our|your)\\s+(?:[\\p{L}\\p{N}-]+\\s+){0,3}?${label}${about}\\s+to\\s+${quote}(?!${plainWord}|the\\s|a\\s|an\\s)([^\\s"'\`”»]+)`,
  `${start}(?:${label}|${loose})\\s+${quote}(${odd})`,
  `(?<!mkdir )--?(?:p|pw|pass|password|passphrase|token|api-?key|secret|auth)(?:[ =]+)${quote}([^\\s"'\`”»-][^\\s"'\`”»]{3,})`,
  `(?<![^\\s"'\`“„«(])([^\\s"'\`“„«(]+)["'\`”»]?\\s+(?:is|as|ist|als|es|est)\\s+(?:the|my|our|your|a|an|das|mein|unser|la|mi|le|mon)\\s+(?:[\\p{L}\\p{N}-]+\\s+){0,3}?${label}(?![\\p{L}])`,
  `(?<![^\\s"'\`“„«(])(${odd})["'\`”»]?\\s+(?:is|as)\\s+(?:the|my|our|your|a|an)\\s+(?:[\\p{L}\\p{N}-]+\\s+){0,3}?${loose}(?![\\p{L}])`,
].map(part => new RegExp(part, "giu"));

function spokenIn(text: string) {
  return spoken.flatMap(pattern => [...text.matchAll(pattern)].map(match => ({ at: match.index, end: match.index + match[0].length, value: match.slice(1).find(Boolean) ?? "" })));
}
/** A password said in plain words, or a key by its look. For what Ryoni writes down by itself, where a wrong "yes" costs one note. */
export const tellsSecret = (text: string) => secretLike.test(text) || spokenIn(text).length > 0;
/** The values themselves, so the same words can be left out where nothing calls them a password. */
export const toldSecrets = (text: string) => spokenIn(text).map(({ value }) => value.replace(/[.,;:!?)]+$/, "")).filter(value => value.length >= 5);
/** The text without every line that holds a part of a secret. The value may stand on the line below its name. */
export function withoutSecrets(text: string) {
  const found = [...spokenIn(text), ...[...text.matchAll(new RegExp(secretLike.source, "gi"))].map(match => ({ at: match.index, end: match.index + match[0].length }))];
  let from = 0;
  return text.split("\n").filter(line => { const at = from; from += line.length + 1; return !found.some(hit => hit.at < at + line.length && hit.end > at); }).join("\n");
}

const mask = "••••••";
// Only in memory, for as long as this engine runs. Nothing on disk says what to look for.
let handedOut: string[] = [];

/** Shorter values would blank out ordinary words. */
export function rememberSecret(value: string) {
  if (value.length < 6) return;
  // Tool arguments are often JSON inside a string, so the escaped form counts as well. Longest first, as one value can contain another.
  handedOut = [...new Set([...handedOut, value, escaped(value)])].sort((a, b) => b.length - a.length);
}

export function maskSecrets(text: string) {
  for (const value of handedOut) if (text.includes(value)) text = text.replaceAll(value, mask);
  return text;
}

function maskIn(value: unknown, hide = maskSecrets): unknown {
  if (typeof value === "string") return hide(value);
  if (Array.isArray(value)) return value.map(item => maskIn(item, hide));
  // A password can be an ordinary word, and these two say what a record is.
  return value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) =>
    [key, key === "type" || key === "role" ? item : maskIn(item, hide)])) : value;
}

const escaped = (text: string) => JSON.stringify(text).slice(1, -1);
const holdsSecret = (line: string) => handedOut.some(value => line.includes(escaped(value)));

/** Parses one OMP line with handed-out values masked. Masking the raw line instead could break its numbers. */
export function parseMasked(line: string): unknown {
  const value: unknown = JSON.parse(line);
  return holdsSecret(line) ? maskIn(value) : value;
}

/** OMP saves whatever an agent prints. Writing over it at the same length leaves the lines OMP adds next where they belong. */
export async function scrubSecrets(path: string) {
  const file = await open(path, "r+").catch(() => undefined);
  if (!file) return;
  try {
    const data = await file.readFile(), text = data.toString();
    if (Buffer.byteLength(text) !== data.length) return;
    let at = 0;
    for (const line of text.split("\n")) {
      const length = Buffer.byteLength(line);
      if (holdsSecret(line)) {
        const clean = JSON.stringify(maskIn(JSON.parse(line), found => handedOut.reduce((rest, value) =>
          rest.replaceAll(value, "*".repeat(Buffer.byteLength(escaped(value)))), found)));
        if (Buffer.byteLength(clean) === length) await file.write(clean, at);
      }
      at += length + 1;
    }
  } catch { /* A line OMP is still writing. The next turn's end tries again. */ } finally { await file.close(); }
}
