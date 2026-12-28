import type { EngineRequest, EngineResponse } from "../../desktop/src/engine-api";
import { OmpError } from "./harness/omp/client";
import { ryoku, type RyokuRequest } from "./integrations/ryoku";
import { ryokuHere } from "./integrations/ryoku/ryoku-native";

/** Everything Ryoku adds, or undefined where there is no Ryoku desktop. The rest of the engine has no other way in. */
export const desktop = async () => await ryokuHere() ? ryoku : undefined;

/** Forgets what a chat was told about the desktop. Safe to call anywhere: without Ryoku there is nothing to forget. */
export const forgetDesktop = ryoku.forget;

/** Answers for the operations Ryoku owns when it is not here. Reads say so quietly; an action explains itself. */
export function withoutDesktop(op: RyokuRequest["op"] & EngineRequest["op"]): Partial<EngineResponse> {
  if (op === "ryoku-native") return { ryokuNative: { shell: false } };
  if (op === "ryoku-agent-info" || op === "ryoku-agent-reference" || op === "doctor-findings") return {};
  throw new OmpError("This needs a Ryoku desktop.");
}
