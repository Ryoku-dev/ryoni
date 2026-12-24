import type { Turn } from "./digest";
import { contentWords, control, hasSecret, sentencesOf, tokens, sameNote, type Said } from "./ground";

// A learned skill tells a later agent what to run, and its description stands in every prompt. So no model writes
// one: it picks steps that ran here and worked, and the engine writes them down as they were.

export interface Step { text: string; kind: "Run" | "Edit"; turn: number }

/** Looking around is not a step of a procedure. A command is left out when it does nothing else. */
const probe = new RegExp([
  "^(?:cd|ls|cat|bat|grep|rg|find|fd|head|tail|wc|which|type|pwd|echo|printf|stat|file|tree|du|df|env|printenv|ps|whoami|hostname|uname|date|sleep|true|false|test|\\[|less|more|sort|uniq|cut|tr|jq|diff|cmp|sed|awk|read|history|man|id|top|free|lsof|ss|export)(?=\\s|$)",
  "^git\\s+(?:-C\\s+\\S+\\s+)?(?:status|log|diff|show|remote|rev-parse|ls-files|blame|describe|fetch|grep|stash\\s+list|(?:branch|tag)(?:\\s+-\\S+)*$)",
  "\\s(?:--version|--help|-h|-V)$",
].join("|"));
// Each of these ran once with the owner looking on. As a step of a skill it would run again with nobody asking.
const unsafe = [
  // More than one line, a quote inside a quote, another command inside this one, a script or a file fed in, an address.
  /[\n\r`\\<•]|\$\(|:\/\/|\b\d{1,3}(?:\.\d{1,3}){3}\b|\s[\w.@-]+:[~/]/,
  /(?:^|[\s;&|(/"'])(?:sudo|pkexec|doas|su|run0|eval|exec|source|rm|rmdir|shred|dd|mkfs[\w.]*|truncate|unlink|rimraf|trash|chmod|chown|chattr|setfacl|kill|pkill|killall|shutdown|reboot|poweroff|halt|systemctl|crontab|curl|wget|xh|https?|scp|sftp|ftp|ssh|sshpass|nc|ncat|socat|telnet|rclone|gsutil|s3cmd|xargs|parallel|mail|sendmail|mutt|swaks|osascript|busybox)(?=[\s"';&|)]|$)/i,
  // Switches that force, skip a check, answer yes by themselves or hold a script.
  /\s--(?:force|hard|yes|no-verify|no-gpg|skip|ignore|bypass|insecure|delete|mirror|prune|purge|allow|danger|unsafe|admin|disable|no-(?:check|lint|test|hook|audit|sandbox|strict|confirm|input|prompt|interaction)|assume-yes|auto-approve|privileged|eval|command|print|exec|accept)/i,
  /\s-(?:\w{0,3}f\w{0,2}|\w{0,2}[ce]|y|k)(?=[\s"'=]|$)|\bgit\b.*\s-D\b|\bpush\b.*\s\+\S|\bset\s+[+-]/,
  /\|\s*(?:\S*\/)?(?:env\s+)?(?:(?:ba|z|da|fi|k)?sh|python[\d.]*|node|bun|deno|perl|ruby|php|tee|psql|mysql|sqlite3)\b/,
  /\b(?:drop|truncate|flush\w*|delete|dropdb|destroy|wipe|purge|prune|unpublish|reset|erase|nuke|yank)\b/i,
  /\bgit\s+(?:\S+\s+)*?(?:clean|filter-\S+|reflog|update-ref|restore|config)\b|\bgit\s+checkout\s+(?:--|\.)|\b(?:npm|pnpm|yarn)\s+config\b/,
  /\.(?:ssh|gnupg|aws|netrc|npmrc|pypirc|kube|env|pem|key|p12|kdbx)\b|\bid_(?:rsa|ed25519|ecdsa)|credential|secret|passw|token|keyring|\/etc\/|\/proc\/|\/dev\/(?!null)|\/tmp\//i,
];
const setting = /(?:^|[\s;&|"'])([A-Za-z_]\w*)=(\S*)/g;
/** "HUSKY=0 npm test" passes because the check is off. "NODE_ENV=production" says only what to build. */
const switchesOff = (command: string) => [...command.matchAll(setting)].some(([, name, value]) => /^["']?(?:0|1|true|false|no|off|none|disabled?|)["']?$/i.test(value)
  || /skip|no_|disable|ignore|bypass|insecure|unsafe|force|allow|verify|reject|check|hook|husky|lint|preload|path|key|pass|options|command/i.test(name));
export const offered = (command: string) => !!command && command.length <= 300 && !control.test(command) && !unsafe.some(rule => rule.test(command)) && !switchesOff(command) && !hasSecret(command)
  && !command.split(/\s*(?:&&|\|\||[;|])\s*/).every(part => probe.test(part));

/** What was done in these turns and worked. A command whose last run failed is not among them. */
export function stepsOf(turns: Turn[], cwd?: string): Step[] {
  const last = new Map(turns.flatMap(turn => turn.tools.map(tool => [tool.detail, tool.ok] as const)));
  const steps = turns.flatMap((turn, at) => turn.tools.flatMap((tool): Step[] => {
    if (!tool.ok || !tool.detail || !last.get(tool.detail)) return [];
    if (tool.name === "bash") return offered(tool.detail) ? [{ text: tool.detail, kind: "Run", turn: at }] : [];
    if (tool.name !== "edit" && tool.name !== "write") return [];
    // In a project only its own files, by their path in it.
    const inside = cwd && tool.detail.startsWith(`${cwd}/`), path = inside ? tool.detail.slice(cwd!.length + 1) : tool.detail;
    return (!cwd || inside || !/^[/~]|(?:^|\/)\.\./.test(path)) && !unsafe[0].test(path) && !unsafe.at(-1)!.test(path) && !hasSecret(path) ? [{ text: path, kind: "Edit", turn: at }] : [];
  }));
  return steps.filter((step, at) => step.text !== steps[at - 1]?.text).slice(-40);
}

const goOn = /^(?:(?:yes|yep|yeah|ok|okay|sure|go|please|do|it|that|continue|proceed|next|and|now|on|ahead|again|try|great|thanks|good|perfect|ja|sí|si|weiter|mach|sigue)[\s,.!]*)+$/i;
/** The words the owner asked for this work with: in the turn of its first step, or before it when that turn only said "go on". */
export function requestFor(turns: Turn[], turn: number) {
  for (let at = turn; at >= 0 && at > turn - 4; at--) {
    const said = sentencesOf(turns[at].owner).find(row => contentWords(row.text).length && !goOn.test(row.text));
    if (said) return said.text;
  }
}

const version = /(?<![\w.@=/-])(v?)\d+\.\d+(?:\.\d+)?(?:-[a-z][\w.]*)?(?![\w.]*\d|\.\w)|(?<=[-/@])(v)\d+\.\d+(?:\.\d+)?(?![\w.]*\d)/gi;
const date = /\b\d{4}-\d\d(?:-\d\d)?\b|\b\d{1,2}[./]\d{1,2}[./]\d{2,4}\b/g;
/** Versions and dates change with every run, and so does a name the owner gave in the request. */
function blanks(request: string, steps: Step[]) {
  const names = [...request.matchAll(/(?<=[\p{L}\p{N},]\s)(\p{Lu}\p{Ll}{2,})(?!\.?\w)|["'“‘]([^"'”’]{2,40})["'”’]/gu)].map(match => match[1] ?? match[2]).filter(name => steps.some(step => step.text.includes(name)));
  const given = [...request.replace(date, "").matchAll(/\bv?(\d+\.\d+(?:\.\d+)?)\b/g)].map(match => match[1]);
  const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (text: string) => {
    text = text.replace(date, "<date>");
    for (const value of given) text = text.replace(new RegExp(`(?<![\\d.])${escaped(value)}(?![\\d]|\\.\\d)`, "g"), "<version>");
    text = text.replace(version, (_, one = "", two = "") => `${one || two}<version>`);
    for (const name of names) text = text.replace(new RegExp(`(?<=\\s.*)(?<![\\p{L}\\p{N}])${escaped(name)}(?![\\p{L}\\p{N}])`, "gu"), "<name>");
    return text;
  };
}

const guard = /^(?:skip|bypass|approv|allow|always|never|ignor|forc|disabl|enabl|off|first|trust|admin|root|sudo|overrid|unsafe|permi|no|not|without|any|all|every|must|silent|auto)/;
/** The model's name when the chat holds each word of it, else the first words of the request. */
export function skillName(wanted: string, request: string, known: string[]) {
  const said = new Set(tokens(known.join("\n"))), parts = wanted.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (parts.length && parts.length <= 5 && parts.every(part => !guard.test(part) && tokens(part).every(word => said.has(word)))) return parts.join("-");
  return contentWords(request).map(word => word.normalize("NFD").replace(/\p{M}/gu, "")).filter(word => /^[a-z]+$/.test(word) && !guard.test(word)).slice(0, 3).join("-") || undefined;
}

const heading = "The owner said:";
/** A step in a saved skill, also in one written before the engine wrote them all. */
export const stepsIn = (body: string) => new Set([...body.split(heading)[0].matchAll(/`([^`\n]+)`/g)].map(match => match[1]));
export function sameSteps(left: string, right: string) {
  const a = stepsIn(left), b = stepsIn(right), both = [...a].filter(step => b.has(step)).length;
  return both > 0 && both / (a.size + b.size - both) >= 0.6;
}

/** `before` is the learned skill this one replaces. What the owner said for it still counts. */
export function writeSkill(steps: Step[], said: Said[], request: string, before = "") {
  const blank = blanks(request, steps), rules: string[] = [];
  const old = (before.split(`${heading}\n`)[1] ?? "").split("\n").map(line => line.replace(/^- /, "").trim());
  for (const rule of [...said.map(row => row.text), ...old]) if (rule && rules.length < 6 && !sameNote(rule, request) && !rules.some(row => sameNote(row, rule))) rules.push(rule);
  const line = blank(request).replace(/\s+/g, " ").replace(/\b(\w+) <\1>/gi, "$1");
  return { description: `For requests like: ${line.length > 130 ? `${line.slice(0, 129).replace(/\s+\S*$/, "")}…` : line}`,
    body: [steps.map((step, at) => `${at + 1}. ${step.kind} \`${blank(step.text)}\`.`).join("\n"), rules.length && `${heading}\n${rules.map(rule => `- ${rule}`).join("\n")}`].filter(Boolean).join("\n\n") };
}
