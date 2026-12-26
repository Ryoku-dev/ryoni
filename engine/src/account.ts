import { execFile } from "node:child_process";
import { OmpError } from "./harness/omp/client";

/** What free asks are counted by, made by ryoku-hub next to the key; "" until it hands one out. */
export let emberMark = "";

/** This computer's Ember key. The desktop's Ryoku Account makes it, so nobody types or sees one. */
export function emberKey(): Promise<string> {
  return new Promise((resolve, reject) => execFile("ryoku-hub", ["account", "ember"], { timeout: 60_000 }, (error, stdout) => {
    let key: unknown, mark: unknown;
    try { ({ key, computer: mark } = JSON.parse(stdout)); } catch { /* refused below */ }
    emberMark = typeof mark === "string" && /^[0-9a-f]{64}$/.test(mark) ? mark : "";
    if (!error && typeof key === "string" && key.startsWith("emb_")) resolve(key);
    else reject(new OmpError("Sign in to your Ryoku Account in Ryoku Settings first. Ember comes with Ryoku Ember."));
  }));
}
