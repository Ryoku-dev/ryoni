import { readFile } from "node:fs/promises";
import { isIP } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { isRyoniLocal, thisComputer } from "../../../desktop/src/harness/local-api";
import { record, string } from "./adapter";
import { agentDir } from "./ryoni/providers";
import { privateAddress } from "./ryoni/web";

const homeProvider = /^(?:local|ollama|lm-?studio|llama[._-]?cpp|llamafile|vllm|strata|jan|koboldcpp)$/i;

/**
 * A model on this computer or on the home network. Those are mostly small, and a small one plans the wrong
 * setting (3 of 40 tries with a 9B, none with Ember), so the app is told and may keep its planning tool back.
 * ponytail: every such model counts as small; go by its size once a big one is measured.
 */
export async function runsAtHome(harness: string, provider: string, model: string) {
  if (provider === thisComputer || isRyoniLocal(provider, model) || homeProvider.test(provider)) return true;
  const read = async (path: string) => record(JSON.parse(await readFile(path, "utf8").catch(() => "{}")));
  // OMP keeps its addresses in YAML, so there only the provider's name tells.
  const saved = harness === "ryoni" ? record((await read(join(agentDir, "providers.json")))[provider])
    : harness === "pi" ? record(record((await read(join(process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"), "models.json"))).providers)[provider]) : {};
  const host = URL.parse(string(saved.baseUrl) ?? "")?.hostname.replace(/^\[|\]$/g, "");
  return !!host && (!/[.:]/.test(host) || /\.(?:localhost|local|lan|internal|home\.arpa|ts\.net)$/i.test(host) || isIP(host) > 0 && privateAddress(host));
}
