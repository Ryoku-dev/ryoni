import { spawn } from "node:child_process";
import { open, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { ConversationApproval } from "../../../../desktop/src/conversation-tools-api";
import { ryokuPages } from "../../../../desktop/src/integrations/ryoku/ryoku-native-api";
import { newDoctor } from "../../../../desktop/src/integrations/ryoku/doctor-bot";
import { doctorBotId, type Workspace } from "../../../../desktop/src/model";
import type { HostTool } from "../../chat/host-tools";
import { approveConversationAction } from "../../conversation-approvals";
import { OmpError } from "../../harness/omp/client";
import { localCommand } from "../../commands";
import { openRyokuSettings, ryokuHere } from "./ryoku-native";
import { askPassword } from "../../secret-requests";
import { refreshBuiltInDocuments } from "../../bot-files";

interface Finding { id: string; name: string; status: string; detail: string; remedy?: string }
interface RunEvent { event: string; text?: string; again?: boolean; finding?: Finding }

const state = () => join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "ryoku");
const open_ = (rows: Finding[]) => rows.filter(row => ["todo", "warn", "fail"].includes(row.status));

async function savedRun() {
  const run = JSON.parse(await readFile(join(state(), "doctor.json"), "utf8")) as { at: number; findings: Finding[] };
  if (!Array.isArray(run.findings)) throw new Error("No saved system check.");
  return run;
}

/** The end of a log that can be many megabytes. */
async function tail(path: string, bytes = 12_000) {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat(), length = Math.min(size, bytes);
    return (await file.read(Buffer.alloc(length), 0, length, size - length)).buffer.toString("utf8").replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
  } finally { await file.close(); }
}

/** Added once. Deleting Doctor keeps it gone until the owner asks Ryoku for it again. */
export const withDoctor = (workspace: Workspace, again = false): Workspace | undefined => {
  const here = workspace.bots.some(bot => bot.id === doctorBotId);
  if (workspace.doctorAdded && (here || !again)) return;
  return { ...workspace, doctorAdded: true, bots: here ? workspace.bots : [...workspace.bots, newDoctor()] };
};

/** sha256 of Doctor's instructions and system prompts as shipped before Ryoni kept a marker of what it gave. */
const shippedDoctor = {
  "SOUL.md": new Set(["b1a0c58da0f69b5d631442b36fc98043f009b42d7fe886b45f0a8f6a23c49545"]),
  "SYSTEM.md": new Set([
    "78349b10b118cbd6b2ec526be806723504a3da16be3748c1c38aff878c9f3662", "912545a6907be9efddb97c51bb0ccb11505d5627f7a1a76cd9e54f6e0dd7ee5c",
    "6b58213e462d3d1614531bc4c083b5a76f215e05dec226c873fa1c98a1732527", "a16a681971a6ade90eabc1f220869855c4803110100ff753a591a83e13277560",
    "ef7fcaf223ab370c450e7118c3b04944a82f8a319e9df39309a9615409f7286e", "c07e1b840af80f8f2ba59b2eeb810aba5f0626c09ca2e797b75f000c67cdeff9",
  ]),
};

/** At engine start Doctor takes this release's instructions, unless the owner edited them. Its other fields stay.
 * A refresh that fails leaves Doctor as it was and tries again next start. */
export async function refreshDoctor(workspace: Workspace): Promise<Workspace | undefined> {
  const bot = workspace.bots.find(row => row.id === doctorBotId);
  if (!bot) return;
  const { instructions, systemPrompt } = newDoctor();
  const unedited = await refreshBuiltInDocuments(bot, { "SOUL.md": instructions, "SYSTEM.md": systemPrompt }, shippedDoctor).catch(() => undefined);
  if (!unedited) return;
  const next = { ...bot, instructions: unedited("SOUL.md", bot.instructions) ? instructions : bot.instructions,
    systemPrompt: unedited("SYSTEM.md", bot.systemPrompt) ? systemPrompt : bot.systemPrompt };
  if (next.instructions === bot.instructions && next.systemPrompt === bot.systemPrompt) return;
  return { ...workspace, bots: workspace.bots.map(row => row === bot ? next : row) };
}

export const doctorAvailable = ryokuHere;

/** The last check Ryoku saved, as numbers a screen can show. Reading it never runs a check. */
export async function doctorFindings() {
  const run = await savedRun().catch(() => undefined);
  return run && { at: run.at, checks: run.findings.length, open: open_(run.findings).length };
}
export const doctorContext = "Use ryoni_doctor to check this desktop, gather a system report with evidence, or open a page in Ryoku Settings. Do not send the owner to a terminal for things Doctor or Ryoku Settings can do.";

/** What the owner sends when they press Ask Doctor in Ryoku. */
export async function doctorRequest(about: unknown) {
  if (about === "update") {
    const run = await readFile(join(process.env.XDG_RUNTIME_DIR || "/tmp", "ryoku-update.json"), "utf8")
      .then(text => JSON.parse(text) as { error?: string; label?: string }, () => undefined);
    const why = [run?.label, run?.error].filter(value => typeof value === "string" && value).join(": ").slice(0, 2000);
    return { title: "The Ryoku update failed", text: `The last Ryoku update failed${why ? `:\n\n${why}\n\n` : ". "}Find out why and help me finish it.` };
  }
  const rows = open_((await savedRun().catch(() => undefined))?.findings ?? []).slice(0, 30);
  if (!rows.length) return { title: "System check", text: "Check this computer and tell me how it is doing." };
  return { title: "System check", text: `The system check found ${rows.length === 1 ? "a problem" : `${rows.length} problems`}. Help me fix ${rows.length === 1 ? "it" : "them"}.\n\n${
    rows.map(row => `- ${row.name}: ${row.detail.replace(/\s+/g, " ").slice(0, 500)}`).join("\n")}` };
}

/** Runs doctor's own repair of one check. Its password request becomes Ryoni's private card, so the model never sees it. */
export function runRepair(id: string, ask: (again: boolean, signal: AbortSignal) => Promise<string | undefined>, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn("ryoku", ["doctor", "--events", "--only", id], { stdio: ["pipe", "pipe", "pipe"] });
    const printed: string[] = [];
    let found: Finding | undefined, said = "", ended = false;
    const gone = new AbortController();
    const stop = AbortSignal.any([signal, gone.signal]);
    // Ending the turn declines a waiting password. A repair already under way finishes on its own.
    const leave = () => child.stdin.end();
    signal.addEventListener("abort", leave, { once: true });
    child.stdin.on("error", () => undefined);
    child.stderr.on("data", data => { said = (said + data).slice(-2000); });
    createInterface({ input: child.stdout }).on("line", line => {
      let event: RunEvent;
      try { event = JSON.parse(line) as RunEvent; } catch { return; }
      if (event.event === "line" && event.text) { printed.push(event.text); if (printed.length > 60) printed.shift(); }
      if (event.event === "finding") found = event.finding;
      if (event.event === "done") { ended = true; said = event.text || said; }
      if (event.event === "password") void ask(event.again === true, stop).catch(() => undefined)
        .then(password => { if (!child.stdin.writableEnded) child.stdin.write(`${password ?? ""}\n`); });
    });
    child.once("error", () => reject(new OmpError("Ryoku's doctor could not start.")));
    child.once("close", () => {
      gone.abort();
      signal.removeEventListener("abort", leave);
      if (!ended || !found) { reject(new OmpError(said.trim() || "The repair stopped before it finished.")); return; }
      resolve(JSON.stringify({ result: found, repaired: found.status === "fixed" || found.status === "ok", output: printed }));
    });
  });
}

const checkId = (value: unknown) => {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(value)) throw new OmpError("Use the id of a finding.");
  return value;
};

export function doctorTool(origin: () => ConversationApproval["origin"], readOnly: () => boolean): HostTool {
  return {
    name: "ryoni_doctor", label: "Ryoku doctor", loadMode: "essential",
    description: "Find and repair problems on this Ryoku desktop. findings: the open problems of the last system check, at once. check: look again (about 10 seconds for everything, or give one id). evidence: read what is behind a problem. repair: run Ryoku's own repair for one finding with status todo; the owner approves it and types any password in a private card. settings: open Ryoku Settings for the owner. Status todo can be repaired here, warn and fail need you.",
    parameters: { type: "object", required: ["action"], additionalProperties: false, properties: {
      action: { type: "string", enum: ["findings", "check", "evidence", "repair", "settings"] },
      id: { type: "string", description: "The id of a finding, for check and repair." },
      source: { type: "string", enum: ["report", "update-log", "service"], description: "For evidence. report is the full system report and takes about 30 seconds." },
      unit: { type: "string", description: "The unit name, for source service." },
      scope: { type: "string", enum: ["user", "system"], description: "Where the unit runs. Default system." },
      page: { type: "string", enum: Object.keys(ryokuPages), description: "For settings." },
    } },
    async run(input, signal) {
      signal.throwIfAborted();
      const list = (rows: Finding[], at?: number) => JSON.stringify({ checked: at && new Date(at).toISOString(), checks: rows.length, open: open_(rows) });
      if (input.action === "findings") {
        const run = await savedRun().catch(() => { throw new OmpError("No system check is saved yet. Use check."); });
        return list(run.findings, run.at);
      }
      if (input.action === "check") {
        if (input.id === undefined) return list(JSON.parse(await localCommand("ryoku", ["doctor", "--json"], 120_000, { signal })) as Finding[]);
        return localCommand("ryoku", ["doctor", "--json", "--only", checkId(input.id)], 60_000, { signal });
      }
      if (input.action === "evidence") {
        if (input.source === "update-log") return tail(join(state(), "update-log.txt")).catch(() => { throw new OmpError("There is no update log yet."); });
        if (input.source === "report") {
          await localCommand("ryoku", ["doctor", "--report"], 180_000, { signal });
          return readFile(join(state(), "doctor-report.txt"), "utf8").then(text => text.slice(0, 40_000));
        }
        if (input.source !== "service") throw new OmpError("Choose report, update-log or service.");
        if (typeof input.unit !== "string" || !/^[a-z0-9][a-z0-9@:._\\-]{0,199}$/i.test(input.unit)) throw new OmpError("Give the exact unit name.");
        const scope = input.scope === "user" ? ["--user"] : [];
        // systemctl status exits non-zero for a failed unit, which is when it is worth reading.
        const read = (program: string, args: string[]) => localCommand(program, [...scope, ...args], 15_000, { signal })
          .catch((error: Error) => error.message);
        return `${await read("systemctl", ["status", "--no-pager", "--lines=0", input.unit])}\n\n${await read("journalctl", ["--unit", input.unit, "--boot", "--no-pager", "--lines=80"])}`;
      }
      if (input.action === "settings") {
        await openRyokuSettings(input.page);
        return "Opened. Wait for the owner to say how it went.";
      }
      if (input.action !== "repair") throw new OmpError("Choose a doctor action.");
      const id = checkId(input.id);
      if (readOnly()) throw new OmpError("This chat has read-only access, so nothing can be repaired here.");
      const [finding] = JSON.parse(await localCommand("ryoku", ["doctor", "--json", "--only", id], 60_000, { signal })) as Finding[];
      if (finding?.status !== "todo") return JSON.stringify({ result: finding, note: "Ryoku has no automatic repair for this now. Nothing was changed." });
      await approveConversationAction({ action: "doctor", origin: origin(), target: finding.name, detail: finding.detail }, signal);
      return runRepair(id, (again, stop) => askPassword(origin(), again ? "That password was not accepted. Try again." :
        `Doctor needs your password to repair: ${finding.name}.`, stop), signal);
    },
  };
}
