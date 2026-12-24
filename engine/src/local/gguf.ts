import { open } from "node:fs/promises";
import type { ModelShape } from "../../../desktop/src/harness/local-api";

type Value = string | number | boolean | Value[] | undefined;
class Short extends Error {}

/**
 * The settings at the head of a GGUF file. Files come from strangers, so every length is checked
 * against the bytes in hand. Stops at the tokenizer when `shapeOnly`, which is in the first few KB.
 */
export function readHeader(data: Buffer, shapeOnly = false): Record<string, Value> {
  if (data.toString("latin1", 0, 4) !== "GGUF") throw new Error("This is not a GGUF model file.");
  let at = 8;
  const need = (size: number) => { if (!(size >= 0) || at + size > data.length) throw new Short("more"); at += size; return at - size; };
  const long = () => Number(data.readBigUInt64LE(need(8)));
  const text = () => { const size = long(), from = need(size); return data.toString("utf8", from, from + size); };
  const fixed: Record<number, [number, (from: number) => Value]> = {
    0: [1, from => data.readUInt8(from)], 1: [1, from => data.readInt8(from)], 2: [2, from => data.readUInt16LE(from)], 3: [2, from => data.readInt16LE(from)],
    4: [4, from => data.readUInt32LE(from)], 5: [4, from => data.readInt32LE(from)], 6: [4, from => data.readFloatLE(from)], 7: [1, from => !!data.readUInt8(from)],
    10: [8, from => Number(data.readBigUInt64LE(from))], 11: [8, from => Number(data.readBigInt64LE(from))], 12: [8, from => data.readDoubleLE(from)],
  };
  const value = (type: number): Value => {
    if (type === 8) return text();
    if (type !== 9) { const kind = fixed[type]; if (!kind) throw new Error("This model file is damaged."); return kind[1](need(kind[0])); }
    const inner = data.readUInt32LE(need(4)), count = long(), kind = fixed[inner];
    // token lists run to hundreds of thousands of entries: step over them
    if (kind && count > 4096) { need(kind[0] * count); return undefined; }
    if (!kind && inner !== 8) throw new Error("This model file is damaged.");
    const items: Value[] = [];
    for (let index = 0; index < count; index++) { const item = value(inner); if (count <= 4096) items.push(item); }
    return items;
  };
  long();
  const count = long(), out: Record<string, Value> = {};
  for (let index = 0; index < count; index++) {
    const key = text();
    if (shapeOnly && key.startsWith("tokenizer.")) break;
    out[key] = value(data.readUInt32LE(need(4)));
  }
  return out;
}

/** Read a file's own header, taking more of it only while the settings go on. */
export async function fileHeader(path: string) {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    for (let take = 4 << 20; ; take *= 4) {
      const data = Buffer.alloc(Math.min(take, size));
      await file.read(data, 0, data.length, 0);
      try { return readHeader(data); } catch (error) { if (!(error instanceof Short) || take >= size || take > 256 << 20) throw error; }
    }
  } finally { await file.close(); }
}

const number = (value: Value) => typeof value === "number" && Number.isFinite(value) ? value : undefined;

/** How much memory a conversation takes, from the attention settings. Undefined when the header does not say. */
export function shapeOf(header: Record<string, Value>): ModelShape | undefined {
  const arch = header["general.architecture"];
  if (typeof arch !== "string") return undefined;
  const get = (key: string) => header[`${arch}.${key}`], num = (key: string) => number(get(key));
  const layers = num("block_count"), context = num("context_length"), heads = num("attention.head_count"), width = num("embedding_length");
  if (!layers || layers > 4096 || !context) return undefined;
  const size = heads && width ? width / heads : undefined;
  const key = num("attention.key_length") ?? size, val = num("attention.value_length") ?? size;
  const kvHeads = get("attention.head_count_kv") ?? heads, pattern = get("attention.sliding_window_pattern"), window = num("attention.sliding_window");
  if (!key || !val || kvHeads === undefined) return undefined;
  // a few architectures keep a conversation in only some layers, or let later layers reuse earlier ones
  const every = num("full_attention_interval") ?? 1, own = layers - (num("attention.shared_kv_layers") ?? 0);
  const shortKey = num("attention.key_length_swa") ?? key, shortVal = num("attention.value_length_swa") ?? val;
  let perToken = 0, short = 0;
  for (let layer = 0; layer < own; layer++) {
    if (every > 1 && (layer + 1) % every) continue;
    const rows = Array.isArray(kvHeads) ? number(kvHeads[layer]) ?? 0 : number(kvHeads) ?? 0;
    // gpt-oss names a window but no pattern: every second layer uses it
    const slides = !!window && (Array.isArray(pattern) ? pattern[layer] === true : number(pattern) ? (layer + 1) % number(pattern)! !== 0 : arch === "gpt-oss" && layer % 2 === 0);
    if (slides) short += rows * (shortKey + shortVal) * 2; else perToken += rows * (key + val) * 2;
  }
  return { arch, context, perToken, ...(short && window ? { windowed: { perToken: short, size: window } } : {}), ...(num("expert_count") ? { moe: true } : {}) };
}

/** What the chat template lets a model do. */
export function templateOf(template: unknown) {
  const text = typeof template === "string" ? template : "";
  return { tools: /\btools\b/.test(text), thinking: /enable_thinking/.test(text) ? "switch" as const : /reasoning_effort/.test(text) ? "effort" as const : undefined };
}
