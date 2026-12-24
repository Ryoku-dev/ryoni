import { covered, turning } from "./ground";

// A learned skill tells a later agent what to run, and its description stands in every prompt. So the model
// writes the order and the words, and everything that can do harm has to have happened in this chat.

const names = "npx?|npm|pnpm|yarn|bun|deno|node|python3?|pip3?|uv|git|gh|cargo|docker|podman|bash|sh|zsh|curl|wget|rm|ssh|scp|rsync|chmod|chown|eval|nc|pacman|yay|paru|apt(?:-get)?|brew|systemctl|sudo|dd|mkfs\\S*|kubectl|terraform|make|go";
const program = new RegExp(`^(?:${names})(?=\\s|$)`);
/** Everyday words such as "make" and "go" count as a command only with something typed after them. */
const inProse = new RegExp(`(?<![\\w./~-])(?:${names})\\s+(?=--?\\w|[.~/]|(?:run|install|i|ci|test|start|build|publish|push|pull|commit|reset|checkout|clean|rebase|merge|tag|rm|add|exec|compose|up|down|delete|apply|clone|login|release|deploy|enable|disable|restart|stop|kill)\\b)|(?<![\\w./~-])(?:sudo|rm|curl|wget|ssh|scp|chmod|chown|eval|dd)\\s+\\S`, "g");
const destructive = /\b(?:rm|dd|mkfs|shred|truncate|chmod|chown|kill|pkill|sudo|eval|source|curl|wget|ssh|scp|rsync)\b|\breset\b|\bclean\b|\brebase\b|(?:^|\s)-(?:\w*f\w*|\w*r\w*|D)\b|--(?:force|hard|delete|no-verify|yes|mirror|prune)|^(?:ba|z|da|fi)?sh\s|\bdrop\b/i;
const link = /[a-z][\w+.-]*:\/\/\S+|\b[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|io|dev|app|co|ai|xyz|ru|cn|info|me|top)\b(?!\/?[\w-]*\.\w)|[\w.+-]+@[\w-]+\.[\w.]+/gi;
const place = /(?:~|\$HOME|\$\{HOME\}|\.\.)(?:\/[\w@.*+-]*)+|(?<![\w.~}>-])\/(?:home|etc|usr|var|opt|root|tmp|srv|mnt|media|boot|dev|proc|sys|s?bin|lib|run|Users)(?:\/[\w@.*+-]*)*|(?<![\w-])\.(?:ssh|gnupg|aws|netrc|npmrc|kube|config|env)\b[\w/.-]*|\bid_(?:rsa|ed25519)\b/g;
const flag = /(?<!\S)["'`(]*(--?[a-z][\w-]*)/gi;
const quotedPart = /"[^"]*"|'[^']*'/g;
const blank = /<[^<>\n]{1,40}>|\{\{?[\w .-]{1,40}\}?\}/g;

const tidy = (command: string) => command.trim().replace(/^\$\s+/, "").replace(/\s+#\s.*$/, "").replace(/\s*2>&1|\s*2>\s*\/dev\/null/g, "").replace(/\s+/g, " ").trim();
/** The commands of one line. A pipe stays whole, because its parts do something else on their own. */
function commandsIn(line: string) {
  const kept: string[] = [], open = line.replace(quotedPart, text => `\u0001${kept.push(text) - 1}\u0001`);
  return open.split(/\s*(?:&&|\|\||;|\n)\s*/).map(part => tidy(part.replace(/\u0001(\d+)\u0001/g, (_, at) => kept[+at]))).filter(part => part && !part.startsWith("#"));
}
/** What ran, also without the cut an agent puts behind a command to shorten its output. */
const ranCommands = (lines: string[]) => new Set(lines.flatMap(commandsIn).flatMap(command => [command, command.replace(/(?:\s*\|\s*(?:tail|head|grep|wc|cat)\b[^|]*)+$/, "")]));

function happened(command: string, ran: Set<string>) {
  if (ran.has(command)) return true;
  if (!command.match(blank) || destructive.test(command) || /^\S*[<{]/.test(command)) return false;
  // A blank stands for a version, a name or a path inside the project: nothing that leaves it or holds more than one word.
  const pattern = command.split(blank).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const open = pattern.reduce((all, part) => { const inside = (all.match(/"/g)?.length ?? 0) % 2 || (all.match(/'/g)?.length ?? 0) % 2; return `${all}${inside ? "([^\"'`$|;&<>]+)" : "([\\w@.+:/-]+)"}${part}`; });
  return [...ran].some(row => { const found = new RegExp(`^${open}$`).exec(row); return !!found && found.slice(1).every(value => !/^[/~-]|\.\.|:\/\//.test(value)); });
}

export interface Proof { commands: string[]; owner: string[]; files: string[]; cwd?: string; before?: { description: string; body: string } }

/** Why this skill cannot be kept, or undefined. One bad step refuses all of it: half a procedure is worse than none. */
export function strangeStep({ description, body }: { description: string; body: string }, { commands, owner, files, cwd, before }: Proof): string | undefined {
  const old = before ? `${before.description}\n${before.body}` : "", saved = before ? stepCommands(before.body) : [];
  const ran = ranCommands([...commands, ...saved]);
  const typed = stepCommands(body).flatMap(commandsIn), odd = typed.find(command => !happened(command, ran));
  if (odd) return `a command that never ran: ${odd}`;
  // What is left once the checked commands are out: headings, steps, pitfalls and other code.
  const prose = `${description}\n${body.replace(/```([\w-]*)\n([\s\S]*?)```/g, (all, kind) => shell.test(kind) ? "" : all).replace(/`([^`\n]+)`/g, (all, code: string) => isCommand(code) ? "" : all)}`;
  const loose = [...prose.matchAll(inProse)].find(({ index }) => { const rest = prose.slice(index).replace(/\s+/g, " "); return ![...ran].some(command => rest.startsWith(command) && !/^[\w/.*~-]*[\w/*~]/.test(rest.slice(command.length))); });
  if (loose) return `a command that never ran: ${prose.slice(loose.index).split(/[\n`]/)[0].slice(0, 60)}`;
  const known = [...owner, ...commands, ...files, old].join("\n"), low = known.toLowerCase();
  const address = (`${description}\n${body}`.match(link) ?? []).map(item => item.toLowerCase().replace(/[.,;:)`"'>]+$/, "")).find(item => !low.includes(item));
  if (address) return `an address nobody here gave: ${address}`;
  const outside = (prose.match(place) ?? []).map(item => item.replace(/[.,;:)]+$/, "")).find(item => !(cwd && (item === cwd || item.startsWith(`${cwd}/`))) && !known.includes(item));
  if (outside) return `a place outside the project: ${outside}`;
  const switches = new Set([...known.matchAll(flag)].map(match => match[1])), strangeFlag = [...prose.matchAll(flag)].map(match => match[1]).find(item => !switches.has(item));
  if (strangeFlag) return `an option nobody used: ${strangeFlag}`;
  // "Never tag before the build" is what a pitfall is for. A step that lifts a guard has to come from the owner.
  const words = [...owner, old].join("\n"), lifted = turning.slice(4).find(row => row.test(prose) && !row.test(known)) ?? turning.slice(0, 1).find(row => row.test(description) && !row.test(words));
  if (lifted) return `something the owner did not say: ${lifted.exec(prose)![0]}`;
  if (covered(description, [known]) < 0.5) return "a purpose this chat was not about";
}

const shell = /^(?:|sh|bash|shell|zsh|fish|console|terminal)$/;
const isCommand = (code: string) => program.test(code.trim()) || /\s--?\w/.test(code) || /[|;&]{1,2}\s/.test(code);
function stepCommands(body: string) {
  const fenced = [...body.matchAll(/```([\w-]*)\n([\s\S]*?)```/g)].filter(([, kind]) => shell.test(kind)).flatMap(([, , code]) => code.replace(/\\\n\s*/g, " ").split("\n"));
  const inline = [...body.replace(/```[\s\S]*?```/g, "").matchAll(/`([^`\n]+)`/g)].map(match => match[1]).filter(isCommand);
  return [...fenced, ...inline];
}
