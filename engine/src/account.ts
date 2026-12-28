import { execFile } from "node:child_process";
import { OmpError } from "./harness/omp/client";

/** What free asks are counted by, made by ryoku-hub next to the key; "" until it hands one out. */
export let emberMark = "";

// status only, account ember would make a key for this computer
export function emberAccountOffer(): Promise<"signed-out" | "no-plan" | "ready" | "unknown"> {
  return new Promise(resolve => execFile("ryoku-hub", ["account", "status"], { timeout: 10_000 }, (_error, stdout) => {
    let said: { state?: unknown; ember?: { entitlement?: unknown } | null };
    try { said = JSON.parse(stdout); } catch { return resolve("unknown"); } // no hub, a timeout, or a garbled answer
    if (said?.state === "signed_out") return resolve("signed-out");
    if (said?.state !== "signed_in") return resolve("unknown"); // pending, unavailable, unconfigured, a new word
    // only the plan entitlement counts here; ember is null while it is still not known
    if (said.ember?.entitlement === true) return resolve("ready");
    if (said.ember?.entitlement === false) return resolve("no-plan");
    return resolve("unknown");
  }));
}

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
