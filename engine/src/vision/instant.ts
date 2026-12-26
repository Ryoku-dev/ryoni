// Commands plain enough to run without a model. Anything uncertain is undefined, and the model does it.
// Phrase table from freefall (MIT, desktop/licenses/freefall-MIT.txt).

type Direction = "up" | "down" | "left" | "right";
export interface Instant { steps: string[]; say: string; scroll?: { direction: Direction; amount: number } }
/** The last instant scroll, and when it ran (ms). */
export interface Last { direction: Direction; amount: number; at: number }
export interface Moment { browser: boolean; at: number }

const browsers = /^(?:(?:org\.mozilla\.)?firefox(?:[-_ ]?(?:esr|developer-?edition|nightly|beta))?|(?:io\.gitlab\.)?librewolf(?:-community)?|(?:ungoogled-)?chromium(?:-browser)?|org\.chromium\.chromium|io\.github\.ungoogled_software\.ungoogled_chromium|(?:com\.)?google[-.]chrome(?:-(?:stable|beta|unstable))?|(?:com\.)?brave(?:[-.]browser)?(?:-(?:beta|nightly))?|vivaldi(?:-stable|-snapshot)?|com\.vivaldi\.vivaldi|(?:com\.)?microsoft[-.]edge(?:-(?:stable|beta|dev))?|(?:com\.)?opera(?:\.opera)?|(?:app\.)?zen(?:[-_]browser(?:\.zen)?)?|(?:net\.)?waterfox(?:\.waterfox)?|(?:one\.ablaze\.)?floorp|(?:net\.imput\.)?helium|thorium(?:-browser)?|(?:net\.)?mullvad(?:-browser|\.mullvadbrowser)|(?:org\.torproject\.)?tor[ -]?browser(?:launcher)?|(?:org\.gnome\.)?epiphany|(?:org\.kde\.)?(?:falkon|konqueror)|(?:org\.)?pale ?moon)$/;
export const isBrowser = (appId: string) => browsers.test(appId.trim().toLowerCase().replace(/\.desktop$/, ""));

const repeatWithin = 15_000, page = 8; // notches: about a screen's height
const polite = /^(?:(?:please|can you|could you)\s+|(?:hey\s+)?(?:freefall|ryoni|oni)(?:\s*,\s*|\s+))+/i;
const tasky = /\b(?:and|then|in|into|on|onto|to|with|for|from|at|about|after|before|until|so|that|which|if)\b|[,;:!?]/i;
const article = /^(?:a|an|the|my|some|this|that|new)\b/i;
const notAnApp = new Set(("tab tabs window windows mode theme view account profile desktop space screen page list grid column columns one other next previous last first "
  + "incognito fullscreen full split dark light english language keyboard layout drive background guide private dry-run it this that them him her").split(" "));

// one key each, and never in a text field: English and Spanish, exact wording only
const shortcuts: [keys: string, say: string, browser: boolean, phrase: string][] = [
  ["ctrl+f", "Opening find.", true, "find|find\\s+(?:on|in)\\s+(?:this\\s+|the\\s+)?page|(?:open|show)\\s+(?:the\\s+)?find(?:\\s+bar)?|search\\s+(?:on\\s+)?(?:this|the)\\s+page|abr[ea]\\s+(?:la\\s+)?barra\\s+de\\s+b[uú]squeda|buscar\\s+en\\s+(?:la|esta)\\s+p[aá]gina"],
  ["alt+left", "Going back.", true, "(?:go\\s+)?back|go\\s+back\\s+a\\s+page|(?:ir\\s+)?atr[aá]s|vuelve\\s+atr[aá]s|volver(?:\\s+atr[aá]s)?|regresar"],
  ["alt+right", "Going forward.", true, "go\\s+forward|(?:ir\\s+)?adelante|avanzar"],
  ["ctrl+r", "Reloading.", true, "(?:reload|refresh)(?:\\s+(?:the|this)\\s+page)?|(?:recarga|recargar|actualiza|actualizar)(?:\\s+(?:la|esta)\\s+p[aá]gina)?"],
  ["ctrl+t", "Opening a new tab.", true, "(?:open\\s+)?(?:a\\s+)?new\\s+tab|(?:abr[ea]\\s+)?(?:una\\s+)?nueva\\s+pesta[nñ]a"],
  ["ctrl+z", "Undoing.", false, "undo(?:\\s+(?:that|it|this))?|deshac(?:er|e)(?:\\s+eso)?"],
  ["ctrl+tab", "Next tab.", false, "(?:(?:go|switch)\\s+to\\s+)?(?:the\\s+)?next\\s+tab"],
  ["ctrl+shift+tab", "Previous tab.", false, "(?:(?:go|switch)\\s+to\\s+)?(?:the\\s+)?prev(?:ious)?\\s+tab"],
  ["ctrl+plus", "Zooming in.", false, "zoom\\s+in"],
  ["ctrl+minus", "Zooming out.", false, "zoom\\s+out"],
];
const phrases = shortcuts.map(([keys, say, browser, phrase]) => ({ keys, say, browser, is: new RegExp(`^(?:${phrase})$`, "i") }));

const press = (keys: string): Instant => ({ steps: [`key ${keys}`], say: `Pressing ${keys}.` });
const scroll = (direction: Direction, amount: number): Instant => ({
  // one step carries 50 notches at most
  steps: Array.from({ length: Math.ceil(amount / 50) }, (_, i) => `scroll ${direction} ${Math.min(50, amount - i * 50)}`),
  say: `Scrolling ${direction}.`, scroll: { direction, amount },
});

const modifier: Record<string, string> = { ctrl: "ctrl", control: "ctrl", alt: "alt", shift: "shift", super: "super", windows: "super", meta: "super", cmd: "super", command: "super" };
const keyName = /^(?:[a-z0-9]|f(?:[1-9]|1[0-2])|enter|return|escape|esc|tab|space|backspace|delete|insert|home|end|pageup|pagedown|up|down|left|right|menu|plus|minus)$/;
function chord(said: string): string | undefined {
  const words = said.replace(/^the\s+/, "").replace(/\s(?:key|keys)$/, "").replace(/page\s+(up|down)/, "page$1").replace(/back\s+space/, "backspace").split(/[\s+]+/).filter(Boolean);
  const key = words.pop();
  if (!key || !keyName.test(key) || words.length > 4 || !words.every(w => Object.hasOwn(modifier, w))) return undefined;
  return [...words.map(w => modifier[w]), key].join("+");
}

/** The name after "open" or "switch to", or undefined when it reads like a task. */
function appName(rest: string): string | undefined {
  const name = rest.replace(/^(?:the|my)\s+/i, "").trim().replace(/\s(?:app|application)$/i, "").replace(/\sfolder$/i, "").trim();
  if (!name || name.length > 60 || name.split(/\s+/).length > 4 || !/^[\p{L}\p{N}_ .'&+~/-]+$/u.test(name) || article.test(name) || tasky.test(name)
    || /^(?:tab|window|it|this|that|them|something|up|a new tab|new tab)$/i.test(name)) return undefined;
  return name;
}

const quoted = (text: string) => /^(?:"([^"]*)"|'(.*)'|“([^”]*)”)$/.exec(text)?.slice(1).find(t => t !== undefined);

export function instant(text: string, last: Last | undefined, now: Moment): Instant | undefined {
  if (text.length > 2000 || text.trim().includes("\n")) return undefined;
  const s = text.trim().replace(polite, "").replace(/,?\s+please[.!]*$/i, "").replace(/[ .!]+$/, "").replace(/’/g, "'").trim();
  const [, verb = "", rest = ""] = /^(\S+)(?:\s+(.*))?$/.exec(s) ?? [];
  const low = s.toLowerCase().normalize("NFC").replace(/^[¡¿]+/, ""), word = verb.toLowerCase();

  const shortcut = phrases.find(p => p.is.test(low));
  // outside a browser these keys mean something else, and the words must not be read as anything else
  if (shortcut) return shortcut.browser && !now.browser ? undefined : { steps: [`key ${shortcut.keys}`], say: shortcut.say };

  if (word === "type" && rest) {
    let body = quoted(rest);
    if (body === undefined) {
      // unquoted words are typed only when they cannot be a description of what to write
      if (tasky.test(rest) || article.test(rest) || /^(?:your|his|her|their|our|me|out|up|something|whatever|what)\b/i.test(rest) || rest.split(/\s+/).length > 6) return undefined;
      body = rest;
    }
    if (!body || /\p{Cc}/u.test(body)) return undefined;
    return { steps: [`type ${body.replace(/\\/g, "\\\\")}`], say: "Typing." };
  }

  if (word === "open" && rest) {
    const link = /^https?:\/\/\S+$/i.test(rest) ? rest : undefined, name = link ?? appName(rest);
    return name ? { steps: [`open ${name}`], say: `Opening ${name}.` } : undefined;
  }
  const to = /^switch\s+to\s+(.+)$/i.exec(s);
  if (to) {
    const name = appName(to[1]);
    if (!name || /[./]/.test(name) || name.toLowerCase().split(/\s+/).some(w => notAnApp.has(w))) return undefined;
    return { steps: [`open ${name}`], say: `Switching to ${name}.` };
  }

  let match = /^scroll\s+(up|down)(?:\s+(?:by\s+)?(\d{1,3})(?:\s+(?:times|notches|steps|lines))?|\s+(a\s+(?:little\s+)?bit|a\s+little|a\s+lot|more))?$/.exec(low);
  if (match) {
    const amount = match[2] ? Number(match[2]) : !match[3] || match[3] === "more" ? 3 : match[3].includes("lot") ? 8 : 1;
    return amount >= 1 && amount <= 30 ? scroll(match[1] as Direction, amount) : undefined;
  }
  match = /^(?:scroll|go|move)\s+(up|down)\s+(?:by\s+)?(?:(half)\s+(?:a\s+|of\s+a\s+)?|(a|one|two|three|four|five|\d{1,2})\s+(?:full\s+|whole\s+|entire\s+)?)(?:page|screen)s?$/.exec(low);
  if (match) {
    const pages = match[2] ? 0.5 : ({ a: 1, one: 1, two: 2, three: 3, four: 4, five: 5 }[match[3]] ?? Number(match[3]));
    return pages > 0 && pages <= 10 ? scroll(match[1] as Direction, pages * page) : undefined;
  }
  match = /^page\s+(up|down)$/.exec(low);
  if (match) return scroll(match[1] as Direction, page);

  const recent = last && now.at - last.at >= 0 && now.at - last.at <= repeatWithin ? last : undefined;
  if (/^(?:(?:another|one\s+more|next)\s+(?:full\s+)?(?:page|screen)|another(?:\s+one)?)$/.test(low)) {
    if (recent) return scroll(recent.direction, recent.amount);
    return /page|screen/.test(low) ? scroll("down", page) : undefined;
  }
  if (word === "press" && rest) {
    const keys = chord(rest.toLowerCase());
    return keys ? press(keys) : undefined;
  }
  if (recent) {
    if (/^(?:again|once\s+more|one\s+more\s+time|keep\s+going|keep\s+scrolling|scroll\s+more|more)$/.test(low)) return scroll(recent.direction, recent.amount);
    if (/^(?:a\s+)?(?:little|tiny|bit|wee)(?:\s+bit)?\s+more$/.test(low)) return scroll(recent.direction, Math.max(1, Math.round(recent.amount / 2)));
  }
  return undefined;
}
