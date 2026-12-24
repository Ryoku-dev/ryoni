import { randomBytes, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ConversationApproval, SecretField } from "../../desktop/src/conversation-tools-api";
import { answerConversationApproval, askOwner } from "./conversation-approvals";
import { OmpError } from "./harness/omp/client";
import type { HostTool } from "./chat/host-tools";
import { runHome } from "./paths";
import { rememberSecret, scrubSecrets } from "./secret-mask";

const root = join(runHome, "secrets");
const lifetime = 30 * 60_000;
type Files = Map<string, string>;
type Request = { origin: string; fields: SecretField[]; files?: Files; keep?: boolean; value?: string };
const asking = new Map<string, Request>();
const handedOut = new Map<string, Set<() => void>>();
const answered = new Set<string>();

const line = (value: unknown, limit: number) => typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().slice(0, limit) : "";

function readFields(input: unknown, label: string): SecretField[] {
  if (input === undefined) return [{ name: "value", label, secret: true }];
  if (!Array.isArray(input) || !input.length || input.length > 6) throw new OmpError("Ask for 1 to 6 fields.");
  const fields = input.map((row: Record<string, unknown> | null): SecretField => {
    const name = row?.name, text = line(row?.label, 80);
    if (typeof name !== "string" || !/^[a-z][a-z0-9_-]{0,39}$/i.test(name) || !text) throw new OmpError("Each field needs a short label and a name made of letters, digits, _ or -.");
    return { name, label: text, placeholder: line(row?.placeholder, 80) || undefined, secret: row?.secret !== false };
  });
  if (new Set(fields.map(field => field.name.toLowerCase())).size !== fields.length) throw new OmpError("Give every field its own name.");
  return fields;
}

function readUrl(value: unknown) {
  if (value === undefined) return;
  try {
    const url = new URL(String(value));
    if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password && url.href.length <= 2000) return url.href;
  } catch { /* Refused below. */ }
  throw new OmpError("Give a full https link, without a user name or password in it.");
}

/** Takes the typed values. Error text never repeats them. */
export async function answerSecretRequest(id: string, values: unknown) {
  const request = asking.get(id);
  if (!request) throw new OmpError("This request has expired.");
  if (request.files) throw new OmpError("This request was already answered.");
  const given = request.fields.map(field => {
    const value = values && typeof values === "object" && Object.hasOwn(values, field.name) ? (values as Record<string, unknown>)[field.name] : undefined;
    if (typeof value !== "string" || !value) throw new OmpError(`Enter a value for ${field.label}.`);
    if (value.length > 8192 || /[\r\n\0]/.test(value)) throw new OmpError(`${field.label} must be one line of at most 8,192 characters.`);
    return { ...field, value };
  });
  const files: Files = request.files = new Map();
  if (request.keep) {
    request.value = given[0].value;
    rememberSecret(request.value);
    answerConversationApproval(id, true);
    return;
  }
  try {
    await mkdir(root, { recursive: true, mode: 0o700 });
    for (const field of given) {
      const path = join(root, `${randomBytes(16).toString("hex")}-${field.name}`);
      files.set(field.name, path);
      await writeFile(path, field.value, { mode: 0o600, flag: "wx" });
      if (field.secret) rememberSecret(field.value);
    }
  } catch {
    request.files = undefined;
    await discard(files);
    throw new OmpError("Ryoni could not store this for the agent. Try again.");
  }
  // The turn can end while the files are written. Nobody is left to use them then.
  if (!asking.has(id)) { await discard(files); throw new OmpError("This request has expired."); }
  keepUntilTurnEnds(request.origin, files);
  answerConversationApproval(id, true);
}

const discard = (files: Files) => Promise.all([...files.values()].map(path => rm(path, { force: true })));

function keepUntilTurnEnds(origin: string, files: Files) {
  const turn = handedOut.get(origin) ?? new Set();
  handedOut.set(origin, turn);
  answered.add(origin);
  const remove = () => {
    clearTimeout(timer);
    turn.delete(remove);
    for (const path of files.values()) rmSync(path, { force: true });
  };
  const timer = setTimeout(remove, lifetime).unref();
  turn.add(remove);
}

export async function endSecretTurn(origin: string, sessionFiles: string[]) {
  for (const remove of handedOut.get(origin) ?? []) remove();
  handedOut.delete(origin);
  if (answered.has(origin)) for (const path of sessionFiles) await scrubSecrets(path);
}

/** At engine start this also clears what a crash left behind. */
export function clearSecretFiles() { rmSync(root, { recursive: true, force: true }); }

export async function requestSecret(input: Record<string, unknown>, origin: ConversationApproval["origin"], signal: AbortSignal) {
  const label = line(input.label, 80), reason = line(input.reason, 300);
  if (!label || !reason) throw new OmpError("Say what you need in label, and why in reason.");
  const fields = readFields(input.fields, label), url = readUrl(input.url);
  const id = randomUUID();
  const request: Request = { origin: origin.id, fields };
  asking.set(id, request);
  const answer = await askOwner({ action: "secret", origin, target: label, detail: reason, secret: { url, fields } }, signal, id).finally(() => asking.delete(id));
  signal.throwIfAborted();
  const files = request.files;
  if (answer && files) {
    return `Saved. ${fields.length === 1 ? "The value is in a file" : "Each value is in its own file"} that Ryoni deletes when this turn ends:
${fields.map(field => `${field.label}: ${files.get(field.name)}`).join("\n")}
Use it only inside a command, for example "$(cat <file>)" or sudo -S -p '' <command> < <file>. Prefer stdin or an environment variable over an argument. Never print it, copy it elsewhere or repeat it.`;
  }
  return answer === undefined ? "Nobody answered within 30 minutes. Continue without it if you can. Otherwise finish, and say what you still need and why."
    : "The user declined. Do not ask for it again or look for it elsewhere. Continue without it, or say what cannot be done without it. Call this the private card, not a tool.";
}

/** One password for the engine's own use. It goes to the program that asked, never to a file or the model. */
export async function askPassword(origin: ConversationApproval["origin"], reason: string, signal: AbortSignal) {
  const id = randomUUID(), fields = readFields(undefined, "Password");
  const request: Request = { origin: origin.id, fields, keep: true };
  asking.set(id, request);
  const allowed = await askOwner({ action: "secret", origin, target: "Password", detail: reason, secret: { fields, unseen: true } }, signal, id).finally(() => asking.delete(id));
  return allowed ? request.value : undefined;
}

export const secretContext = "When you need a password, token, key or code that only the user has, call ryoni_secret. Never ask for one in chat. If the user pastes one anyway, do not repeat it.";

export function secretTool(origin: () => ConversationApproval["origin"]): HostTool {
  return {
    name: "ryoni_secret", label: "Ask for a secret", loadMode: "essential",
    description: "Ask the user for a password, token, key or one-time code in a private card. You get back the path of a temporary file per value, never the value. Use one field per value. The files are deleted when this turn ends, so ask again in a later turn if needed.",
    parameters: {
      type: "object", additionalProperties: false, required: ["label", "reason"],
      properties: {
        label: { type: "string", description: "What you need, in a few words, such as \"GitHub token\"." },
        reason: { type: "string", description: "One sentence on what you will use it for." },
        url: { type: "string", description: "The page where the user can find or create it." },
        fields: {
          type: "array", minItems: 1, maxItems: 6, description: "Leave out for a single secret value.",
          items: {
            type: "object", additionalProperties: false, required: ["name", "label"],
            properties: {
              name: { type: "string", description: "Letters, digits, _ or -." }, label: { type: "string" }, placeholder: { type: "string" },
              secret: { type: "boolean", description: "False shows what is typed, such as a user name. Default true." },
            },
          },
        },
      },
    },
    run: (input, signal) => {
      const { id, title, kind } = origin();
      return requestSecret(input, { id, title, kind }, signal);
    },
  };
}
