import { botCharacters, characterOf, readCharacter } from "../../desktop/src/bot-characters";
import { capabilityLabels, icons, permissionLabels, type Bot, type Capability, type Permission } from "../../desktop/src/model";
import { OmpError } from "./harness/omp/client";
import { refuseOtherHarness } from "./bot-move";
import { workerSelection, type WorkerModels } from "./worker-models";

const fields = {
  name: { label: "Name", max: 80 },
  jobTitle: { label: "Job title", max: 60 },
  purpose: { label: "Purpose", max: 600 },
};

export async function configureWorker(bot: Bot, input: Record<string, unknown>, catalog: WorkerModels | undefined) {
  const next = { ...bot };
  for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
    if (input[key] === undefined) continue;
    const value = input[key];
    if (typeof value !== "string" || value.trim().length > fields[key].max) throw new OmpError("Check the worker’s " + fields[key].label.toLowerCase() + ".");
    next[key] = value.trim();
  }
  if (!next.name) throw new OmpError("Enter a bot name.");
  if (input.permission !== undefined) {
    if (typeof input.permission !== "string" || !Object.hasOwn(permissionLabels, input.permission)) {
      throw new OmpError("Choose read-only, ask or full access.");
    }
    next.permission = input.permission as Permission;
  }
  if (input.icon !== undefined) {
    if (!icons.includes(input.icon as Bot["icon"])) throw new OmpError("Choose an available icon.");
    next.icon = input.icon as Bot["icon"];
  }
  if (input.character !== undefined) {
    const character = readCharacter(input.character);
    if (!character) throw new OmpError("Choose an available portrait.");
    next.character = character;
  }
  if (input.capabilities !== undefined) {
    if (!Array.isArray(input.capabilities) || input.capabilities.some(k => typeof k !== "string" || !Object.hasOwn(capabilityLabels, k))) {
      throw new OmpError("Choose available capabilities.");
    }
    next.capabilities = [...new Set(input.capabilities as Capability[])];
  }
  refuseOtherHarness(input.harness);
  const needsModel = input.provider !== undefined || input.model !== undefined || input.thinkingLevel !== undefined;
  if (!catalog && (needsModel || input.workload === "routine")) throw new OmpError("Could not verify connected models. Check Settings › Models.");
  if (catalog) Object.assign(next, await workerSelection(bot, input, catalog));
  return next;
}

export function workerChanges(next: Bot, prior?: Bot, catalog?: WorkerModels) {
  const rows: string[] = [];
  for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
    if (prior ? prior[key] !== next[key] : next[key] && key !== "name") rows.push(fields[key].label + " · " + (next[key] || "Clear"));
  }
  if (!prior || prior.harness !== next.harness || prior.provider !== next.provider || prior.model !== next.model || prior.thinkingLevel !== next.thinkingLevel) {
    const label = (b: Bot) => {
      const resolved = catalog?.resolve(b);
      const model = b.provider === "auto"
        ? "Default for bots" + (resolved ? " (" + resolved.provider + "/" + resolved.id + ")" : "")
        : b.provider + "/" + (b.model || "default");
      return model + " · " + (b.thinkingLevel || "default effort");
    };
    rows.push("Model · " + (prior ? label(prior) + " → " : "") + label(next));
  }
  if (prior?.permission !== next.permission) {
    rows.push("Access · " + (prior ? permissionLabels[prior.permission] + " → " : "") + permissionLabels[next.permission]);
    if (next.permission === "full") rows.push("This worker can change files and run shell commands without asking.");
  }
  if (prior && characterOf(prior) !== characterOf(next)) rows.push("Pet · " + botCharacters[characterOf(next)].name);
  if (prior && prior.icon !== next.icon) rows.push("Icon · " + next.icon);
  if (prior?.capabilities.join() !== next.capabilities.join()) {
    rows.push("Capabilities · " + (next.capabilities.map(key => capabilityLabels[key]).join(", ") || "None"));
  }
  if (!prior && next.instructions) rows.push("Instructions\n" + next.instructions);
  if (!prior && next.systemPrompt) rows.push("System prompt\n" + next.systemPrompt);
  return rows.join("\n");
}
