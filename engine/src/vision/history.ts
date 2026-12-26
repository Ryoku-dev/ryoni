// The tasks Oni Vision did, newest first, with long secrets blanked out.
import type { VisionTask } from "../../../desktop/src/vision-api";
import { maskSecrets } from "./memory";
import { readJson, record, visionSettings, writeJson } from "./settings";

const file = "vision-history.json", most = 200;
const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

function stored(): VisionTask[] {
  const saved = readJson(file);
  return (Array.isArray(saved) ? saved : []).filter(t => {
    const task = record(t);
    return typeof task.id === "string" && typeof task.goal === "string" && typeof task.reply === "string" && Array.isArray(task.trail) && typeof task.at === "number";
  }) as VisionTask[];
}

export function recordTask(task: VisionTask) {
  if (!visionSettings().history) return;
  const kept = { ...task, goal: maskSecrets(task.goal), reply: maskSecrets(task.reply), trail: task.trail.map(maskSecrets) };
  writeJson(file, [kept, ...stored().filter(t => t.id !== task.id)].sort((a, b) => b.at - a.at).slice(0, most));
}

export function history(query = ""): VisionTask[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  return stored().sort((a, b) => b.at - a.at).filter(t => {
    const text = plain([t.goal, t.reply, ...t.trail].join(" "));
    return words.every(word => text.includes(word));
  });
}

/** Without an id, the whole history. */
export function removeHistory(id?: string) {
  writeJson(file, id === undefined ? [] : stored().filter(t => t.id !== id));
}
