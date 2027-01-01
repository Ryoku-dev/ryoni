// Every provider Ryoni knows, straight from its runtime: none may send a picture without a yes
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ollamaCloud, thisComputer } from "../desktop/src/harness/local-api";
import { agentDir, runtime } from "./src/harness/ryoni/providers";
import { failover } from "./src/harness/ryoni/pool-direct";

// a failed check ends the run, or a client stuck on a socket would hold the suite forever
process.prependListener("uncaughtException", (error) => { console.error(error); process.exit(1); });

const MARK = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const TAG = MARK.slice(0, 40);
const hasPicture = (body: string) => body.includes(TAG) || /"image_url"|"inlineData"|"inline_data"|"input_image"|"image_bytes"/.test(body);
const nowhere = "http://127.0.0.1:9/v1";
const KEY = "sk_made_up";
// codex and copilot want a session token, not a key
const jwt = "e30." + Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "made-up" }, exp: 4e9 })).toString("base64url") + ".x";

// providers that need more than a key: a made-up value is all it takes to reach their client
process.env.AZURE_OPENAI_BASE_URL = `${nowhere}/azure`;
process.env.CLOUDFLARE_ACCOUNT_ID = "made-up-account";
process.env.CLOUDFLARE_GATEWAY_ID = "made-up-gateway";

// nothing may leave this computer: every request is kept here and answered with a refusal
let bodies: string[] = [];
const keep = (body: string) => { if (body.length > 40) bodies.push(body); };
globalThis.fetch = (async (input: any, init: any) => {
  const request = input instanceof Request ? input : new Request(input, init);
  keep(await request.clone().text().catch(() => ""));
  return new Response('{"error":{"message":"made-up key"}}', { status: 400, headers: { "content-type": "application/json" } });
}) as typeof fetch;

// a saved models.dev list, written before the catalog is read the first time
mkdirSync(agentDir, { recursive: true, mode: 0o700 });
writeFileSync(join(agentDir, "models-dev.json"), JSON.stringify({ version: 2, at: Date.now(), providers: [{ id: "neura", name: "Neura", api: `${nowhere}/neura/v1`,
  models: [{ id: "one", name: "One", context: 65536, output: 8192, reasoning: false, image: true, cost: { input: 1, output: 1 }, released: "2026-06-01" }] }] }));

// charm, a provider added by URL and the models.dev list all join through Ryoni's own runtime
const config = { charm: KEY, neura: KEY, "custom.mine": { name: "Mine", baseUrl: `${nowhere}/mine/v1`, apiKey: KEY, models: ["sees"], contextWindow: 65_536 } };
const notPaid = new Set(["pool", "ember", "local", thisComputer, ollamaCloud]);
const rt: any = await runtime(config as any);
const target = { id: "paid", name: "Paid", api: "openai-completions", provider: "pool", input: ["text"], reasoning: false, contextWindow: 65_536, maxTokens: 8192,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } } as any;

// one row per provider and per api it serves: `model` for the context check, `reader` for the wire check
type Row = { provider: string; api: string; model: string; reader?: string };
const rows: Row[] = [];
for (const provider of rt.getProviders()) {
  if (notPaid.has(provider.id)) continue;
  const byApi = new Map<string, Row>();
  for (const model of rt.getModels(provider.id) ?? []) {
    const row: Row = byApi.get(model.api) ?? { provider: provider.id, api: model.api, model: model.id };
    if (model.input?.includes("image") && !row.reader) row.reader = model.id;
    byApi.set(model.api, row);
  }
  rows.push(...byApi.values());
}

const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const pictures = () => ({ systemPrompt: "look at this", messages: [
  { role: "user", timestamp: 1, content: [{ type: "text", text: "the screen" }, { type: "image", data: MARK, mimeType: "image/png" }] },
  { role: "assistant", api: "openai-completions", provider: "openai", model: "gpt", usage, stopReason: "toolUse", timestamp: 2, content: [{ type: "toolCall", id: "call_1", name: "look", arguments: {} }] },
  { role: "toolResult", toolCallId: "call_1", toolName: "look", isError: false, timestamp: 3, content: [{ type: "text", text: "here it is" }, { type: "image", data: MARK, mimeType: "image/png" }] }],
  tools: [{ name: "look", description: "look", parameters: { type: "object", properties: {} } }] } as any);

const countPictures = (context: any) => context.messages.reduce((sum: number, message: any) =>
  sum + (Array.isArray(message.content) ? message.content.filter((part: any) => part.type === "image").length : 0), 0);

const { createAssistantMessageEventStream } = await import("@earendil-works/pi-ai");

/** One step through the real failover. Without `send` the context is caught at a stub client instead of a real one. */
async function run(row: Row, id: string, yes: boolean, send?: (model: any, context: any, options: any) => any) {
  const given: any[] = [];
  const stream = send ?? ((_model: any, context: any) => { given.push(context); const closed = createAssistantMessageEventStream(); closed.end(); return closed; });
  for await (const event of failover({ target, options: { maxRetries: 0, transport: "sse", signal: AbortSignal.timeout(8000) } as any, stream,
    create: createAssistantMessageEventStream, model: (provider: string, model: string) => {
      // the AWS SDK ignores fetch and would dial Amazon, so its endpoint stays on this machine
      const found: any = rt.getModel(provider, model);
      return provider === "amazon-bedrock" ? { ...found, baseUrl: nowhere } : found;
    },
    context: pictures(),
    steps: [{ kind: "direct", provider: row.provider, model: id, ...(yes ? {} : { picture: false }) }] })) void event;
  return given;
}

/** The context check runs for every provider, whether or not its own client is reached below. */
test("failover hands every provider a context with no pictures", async () => {
  const missed: string[] = [];
  for (const row of rows) {
    for (const [yes, want] of [[false, 0], [true, 2]] as const) {
      const given = await run(row, row.model, yes);
      if (given.length !== 1 || countPictures(given[0]) !== want) missed.push(`${row.provider} ${row.api} ${yes ? "with" : "without"} a yes got ${given.length ? countPictures(given[0]) : "no context"}`);
    }
  }
  assert.deepEqual(missed, []);
});

/** The clients themselves: without a yes no request may carry a picture, and the same model must carry one with a yes. */
test("no reached provider sends a picture without a yes", async () => {
  const leaked: string[] = [], unproven: string[] = [], blocked: string[] = [];
  for (const row of rows) {
    if (!row.reader) continue;
    try { await rt.setRuntimeApiKey(row.provider, row.provider === "openai-codex" || row.provider === "github-copilot" ? jwt : KEY); } catch { /* a provider that will not take a key is caught below */ }
    const silent = await bodiesOf(row, row.reader, false), said = await bodiesOf(row, row.reader, true);
    if (!said.length || !said.some(hasPicture)) { blocked.push(`${row.provider} ${row.api}`); continue; }
    if (!silent.length) unproven.push(`${row.provider} ${row.api} sent nothing at all`);
    const withPicture = silent.filter(hasPicture);
    if (withPicture.length) leaked.push(`${row.provider} ${row.api} sent ${withPicture.length} request(s) with a picture`);
  }
  assert.deepEqual(leaked, [], "a provider read a picture without a yes");
  assert.deepEqual(unproven, [], "a provider reached with a yes still sent nothing without one");
  const extra = blocked.filter((id) => !blockedList.includes(id)).map((id) => `${id}: not reached, and not on the list below`);
  const stale = blockedList.filter((id) => !blocked.includes(id)).map((id) => `${id}: on the list below, but its client was reached`);
  assert.deepEqual([...extra, ...stale], [], "the list of providers whose client was not reached is out of date");
});

async function bodiesOf(row: Row, id: string, yes: boolean) {
  bodies = [];
  await run(row, id, yes, (model, context, options) => rt.streamSimple(model, context, options));
  return bodies;
}

// providers whose client is not reached: a transport this test cannot see into, or a sign-in it cannot fake
const blockedList = [
  "amazon-bedrock bedrock-converse-stream", // the AWS SDK builds and signs its own request, outside fetch
  "google-ai-ultra google-interactions", // needs a Google sign-in, not a key this test can write
  "openai-codex openai-codex-responses", // needs a ChatGPT subscription token, not a key
];
