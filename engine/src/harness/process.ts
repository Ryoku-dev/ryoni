import { execFile } from "node:child_process";
import { spawnHarness } from "./instructions";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import { parseMasked } from "../secret-mask";
import { OmpError } from "./omp/client";
import { providerEnvironment } from "./omp/environment";

// Where each program keeps its own settings. Anything else from Ryoni's own environment stays out.
const own = ["CODEX_HOME", "CODEX_API_KEY", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX",
  "OPENCODE_CONFIG", "OPENCODE_CONFIG_DIR", "LITTLE_CODER_MODELS_FILE", "LLAMACPP_BASE_URL", "LLAMACPP_API_KEY", "OLLAMA_BASE_URL", "LMSTUDIO_BASE_URL"];

export function harnessEnvironment(cwd: string, extra: NodeJS.ProcessEnv = {}) {
  const env = providerEnvironment(cwd);
  for (const key of own) if (process.env[key] !== undefined) env[key] = process.env[key];
  // Where Ryoni installs them, which a desktop session does not always search.
  env.PATH = [env.PATH, join(homedir(), ".local/bin")].filter(Boolean).join(":");
  return { ...env, ...extra };
}

const exec = promisify(execFile);
export async function run(command: string, args: string[], timeout = 12_000, env = harnessEnvironment(process.cwd()), signal?: AbortSignal) {
  const { stdout, stderr } = await exec(command, args, { env, timeout, maxBuffer: 8 * 1024 * 1024, signal });
  return (stdout || stderr).trim();
}

export const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";

/** A program that speaks one JSON value per line. */
export function jsonProcess(command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; name: string; signal?: AbortSignal },
  receive: (value: Record<string, unknown>) => void, closed: (reason?: string) => void) {
  const child = spawnHarness(command, args, { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"] });
  let problem = "", over = false;
  const done = new Promise<void>(resolve => {
    const finish = (reason?: string) => { if (over) return; over = true; closed(reason); resolve(); };
    child.once("error", error => finish(missing(error) ? `${options.name} is not installed. Install it in Settings › Other agents.` : `Ryoni could not start ${options.name}.`));
    child.once("close", () => finish(lastLine(problem)));
  });
  child.stdin.on("error", () => undefined);
  child.stderr.on("data", (data: Buffer) => { problem = (problem + data.toString()).slice(-4000); });
  createInterface({ input: child.stdout }).on("line", line => {
    if (!line.trimStart().startsWith("{")) return;
    let value: Record<string, unknown>;
    try { value = parseMasked(line) as Record<string, unknown>; } catch { return; }
    receive(value);
  });
  async function close() {
    if (over) return;
    child.stdin.end();
    if (await Promise.race([done.then(() => true), wait(1200, false, { ref: false })])) return;
    child.kill("SIGTERM");
    if (!await Promise.race([done.then(() => true), wait(1500, false, { ref: false })])) child.kill("SIGKILL");
  }
  // A stop ends the program as close does, so it can still save its own settings.
  if (options.signal?.aborted) void close();
  else options.signal?.addEventListener("abort", () => void close(), { once: true });
  return {
    pid: child.pid,
    send(value: unknown) { if (!over) child.stdin.write(`${JSON.stringify(value)}\n`); },
    close,
  };
}

function lastLine(output: string) {
  // Terminal colours and key-like words have no place in a message to the user.
  const line = output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").split("\n").map(row => row.trim()).filter(Boolean).at(-1);
  return line && line.length < 300 && !/(?:key|token|secret|password|authorization)\S*\s*[:=]/i.test(line) ? line : undefined;
}

/** Requests over {@link jsonProcess}: each waits for the answer with its number. */
export function pendingReplies(name: string) {
  const waiting = new Map<string, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }>();
  let next = 0;
  return {
    id: () => `ryoni-${++next}`,
    wait: (id: string, timeout = 30_000) => new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => { waiting.delete(id); reject(new OmpError(`${name} took too long to answer.`)); }, timeout);
      waiting.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
    }),
    settle(id: unknown, value: Record<string, unknown>, error?: string) {
      const entry = waiting.get(String(id));
      if (!entry) return false;
      waiting.delete(String(id));
      if (error === undefined) entry.resolve(value); else entry.reject(new OmpError(error));
      return true;
    },
    fail(reason: string) { for (const entry of waiting.values()) entry.reject(new OmpError(reason)); waiting.clear(); },
  };
}

const atLimit = /rate.?limit|too many requests|quota|usage limit|hit your .{0,20}limit|limit reached|ran out of requests|\b429\b/i;
const units: [RegExp, number][] = [[/^ms|^milli/, 1], [/^s/, 1000], [/^m/, 60_000], [/^h/, 3_600_000], [/^d/, 86_400_000]];
const length = /(\d+(?:\.\d+)?)\s*(milliseconds?|ms|days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])/i;
const inWords = new RegExp(`\\b(?:again|back|resets?|retry|wait|available)\\b[^\\d.]{0,20}((?:${length.source}[\\s,]*(?:and\\s+)?)+)`, "i");
const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const atClock = new RegExp(`\\b(?:again|back|resets?|available)\\b[^\\d.]{0,16}(?:\\b(${months.join("|")})[a-z]* (\\d{1,2})(?:st|nd|rd|th)?,?(?: (\\d{4}),?)?(?: at)? )?(\\d{1,2})(?::(\\d\\d)(?::\\d\\d)?\\s*(am|pm)?|\\s*(am|pm))(?![a-z\\d])`, "i");

/** When a usage limit ends, as the program or provider wrote it: a length, a clock time, a date or an epoch.
 *  Undefined when it is not a limit or it does not say. A clock time is this computer's own. */
export function limitEnds(reason = "", now = Date.now()): number | undefined {
  if (!atLimit.test(reason)) return;
  const sound = (at: number) => at > now - 300_000 && at < now + 400 * 86_400_000 ? Math.max(at, now) : undefined;
  const epoch = /\b(\d{10})(\d{3})?\b/.exec(reason), stamped = epoch && sound(Number(epoch[1]) * 1000);
  if (stamped) return stamped;
  const date = /\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:\s?(?:Z|UTC|[+-]\d\d:?\d\d))?/.exec(reason);
  if (date) return sound(Date.parse(date[0]));
  const seconds = /retry.?after["\s:=]{1,4}(\d+)(?:["\s,.;)}]|$)(?!\s*[a-z])/i.exec(reason);
  if (seconds) return sound(now + Number(seconds[1]) * 1000);
  const words = inWords.exec(reason)?.[1];
  if (words) return sound(now + [...words.matchAll(new RegExp(length, "gi"))].reduce((sum, [, count, unit]) => sum + Number(count) * units.find(([name]) => name.test(unit.toLowerCase()))![1], 0));
  const clock = atClock.exec(reason);
  if (!clock) return;
  const [, month, day, year, hour, minute = "0"] = clock, half = (clock[6] ?? clock[7])?.toLowerCase(), at = new Date(now);
  if (month) at.setFullYear(Number(year ?? at.getFullYear()), months.indexOf(month.toLowerCase()), Number(day));
  at.setHours(half ? Number(hour) % 12 + (half === "pm" ? 12 : 0) : Number(hour), Number(minute), 0, 0);
  if (at.getTime() <= now - 300_000 && !year) { if (month) at.setFullYear(at.getFullYear() + 1); else at.setDate(at.getDate() + 1); }
  return sound(at.getTime());
}

/** Ryoni's pool writes "about" when no provider said when its limit ends. Such a time is only a guess. */
export const limitGuessed = (reason = "") => /\btry again in about\b/i.test(reason);

/** "14:32", or "26 Dec at 14:32" when that is not today. */
export function clockTime(at: number) {
  const date = new Date(at), time = date.toTimeString().slice(0, 5);
  return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} at ${time}`;
}

/** The same while the program tries again by itself. */
export const retrying = (name: string, reason?: string) =>
  /rate limit|too many requests|\b429\b/i.test(reason ?? "") ? `${name} has to wait for its limit. Trying again.` : `${name} lost its connection to the model. Trying again.`;

/** The reason a program gives, in words that say what to do. */
export function readableFailure(name: string, reason = "") {
  // Ryoni's own harness keeps its keys in Settings › Models, and has other models to turn to.
  const own = name === "Ryoni";
  if (/unauthenticated|unauthorized|not logged in|log ?in|invalid api key|incorrect api key|api key required|credential|\b401\b|\b403\b/i.test(reason)) {
    return own ? "The provider refused the key for this model. Check it in Settings › Models, then send again." : `${name} is not signed in. Sign in from Settings › Other agents, then send again.`;
  }
  if (atLimit.test(reason)) {
    const end = limitEnds(reason), when = !end ? "later" : clockTime(end).includes(" at ") ? `on ${clockTime(end)}` : `at ${clockTime(end)}`;
    // Ryoni and OpenCode set no limit of their own. OpenCode's free models each have one, while the next still answers.
    return own || name === "OpenCode" ? `The provider of this model reached its limit. Try again ${when}, or choose another model.`
      : `${name} reached its usage limit. Try again ${when}, or carry on in another harness.`;
  }
  if (/context (?:window|length|overflow)|too long|maximum context/i.test(reason)) return `This chat is too long for the model in ${name}. Choose one with more context.`;
  if (/overloaded|\b50[0-9]\b/i.test(reason)) return `The model's provider answered with an error. Try sending again${own ? ", or choose another model" : ""}.`;
  // A stream that dies half way says "terminated: other side closed (UND_ERR_SOCKET)", and no network says ENOTFOUND.
  if (/connection|timed out|econn|fetch failed|other side closed|socket|und_err|premature close|network error|enotfound|eai_again|epipe/i.test(reason)) return `${name} lost its connection to the model. Try sending again.`;
  const line = reason.split("\n").map(row => row.trim()).find(Boolean);
  return line && line.length < 240 && !/(?:key|token|secret|password)\S*\s*[:=]/i.test(line) ? `${name}: ${line}` : `${name} could not finish this turn. Try again.`;
}
