// The model pool against fake providers: a failing provider is skipped without the chat seeing it.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { modelLabel, poolCatalog, routeLabel, routeParts } from "../desktop/src/harness/pool-api";
import { transcriptEntry } from "./src/chat/transcript";
import { trimModelsDev, newestFirst } from "./src/harness/ryoni/catalog";
import { failover } from "./src/harness/ryoni/pool-direct";
import { leftFromHeaders, logDirect, noteDirect, opened, poolAvoid, poolChain, poolConfigured, poolForceClear, poolMembers, poolModelsFor, setPaid, outputCap, poolReaders, poolRequest, rankModels, readPool, restFor, serve, setupPool, shape, startPool, stopPool, taskFailure } from "./src/harness/ryoni/pool";

// a failed check ends the run: node:test would wait for the fake providers for good
process.prependListener("uncaughtException", error => { console.error(error); process.exit(1); });

type Handler = (body: Record<string, unknown>, response: ServerResponse) => void;
async function fake(handler: Handler) {
  const hits: Record<string, unknown>[] = [];
  const server = createServer(async (request: IncomingMessage, response) => {
    if (request.method === "GET") return void response.writeHead(404).end();
    let text = "";
    for await (const chunk of request) text += chunk;
    const body = JSON.parse(text);
    hits.push(body);
    handler(body, response);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, hits, close: () => server.close() };
}
const sse = (response: ServerResponse, text: string) => {
  response.writeHead(200, { "content-type": "text/event-stream", "x-ratelimit-limit-requests": "1000", "x-ratelimit-remaining-requests": "990" });
  response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
  response.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } })}\n\n`);
  response.end("data: [DONE]\n\n");
};

const dir = mkdtempSync(join(tmpdir(), "ryoni-pool-"));
// pool.json here holds a fake pool token. Remove it on exit: usage is still flushed after the last test.
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
process.env.RYONI_POOL_PORT = "0";
setupPool(dir, async () => undefined);
const groq = poolCatalog.find(item => item.id === "groq")!, cerebras = poolCatalog.find(item => item.id === "cerebras")!, gemini = poolCatalog.find(item => item.id === "gemini")!;

// 1. a rate-limited provider is passed over, rests, and the next request starts elsewhere
const limited = await fake((_, response) => response.writeHead(429, { "retry-after": "120", "content-type": "application/json" }).end('{"error":{"message":"Rate limit reached: tokens per day"}}'));
const good = await fake((body, response) => sse(response, `hello from ${body.model}`));
groq.baseUrl = limited.url; cerebras.baseUrl = good.url;
await poolRequest({ op: "pool-order", order: ["groq", "cerebras", "gemini"] });
await poolRequest({ op: "pool-set", provider: "groq", key: "gsk_test_key" });
await poolRequest({ op: "pool-set", provider: "cerebras", key: "csk_test_key" });
let served = await serve("free", { model: "free", stream: true, messages: [{ role: "user", content: "hi" }], store: false, max_completion_tokens: 50 }, new AbortController().signal);
assert.ok(served.ok);
assert.equal(served.route.provider.id, "cerebras");
// Groq limits each model separately, so its second model is a real second chance
assert.deepEqual(served.attempts.map(item => [item.provider, item.status]), [["groq", 429], ["groq", 429], ["cerebras", 200]]);
assert.equal(good.hits[0].model, "gpt-oss-120b", "the provider gets its own model id, not the pool's");
assert.equal(good.hits[0].store, undefined, "fields other providers refuse are dropped");
assert.equal(good.hits[0].max_tokens, 50);
served = await serve("free", { model: "free", stream: true, messages: [] }, new AbortController().signal);
assert.ok(served.ok);
assert.equal(served.attempts[0].provider, "cerebras", "a resting provider is tried last");
assert.equal(limited.hits.length, 2);

// 2. a stream that opens with an error moves on before anything reaches the chat
const broken = await fake((_, response) => { response.writeHead(200, { "content-type": "text/event-stream" }); response.end('data: {"error":{"message":"Provider returned error","code":502}}\n\n'); });
await poolRequest({ op: "pool-order", order: ["gemini", "cerebras", "groq"] });
gemini.baseUrl = broken.url;
await poolRequest({ op: "pool-set", provider: "gemini", key: "AIza_test_key" });
served = await serve("free", { model: "free", stream: true, messages: [] }, new AbortController().signal);
assert.ok(served.ok);
assert.deepEqual(served.attempts.map(item => item.provider), ["gemini", "cerebras"]);

// 2b. a reply that ends with nothing in it also moves on
const empty = await fake((_, response) => { response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(`data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", content: "" } }] })}\n\ndata: [DONE]\n\n`); });
gemini.baseUrl = empty.url;
await poolRequest({ op: "pool-set", provider: "gemini", key: "AIza_test_key_2" });
await poolRequest({ op: "pool-order", order: ["gemini", "cerebras", "groq"] });
served = await serve("free", { model: "free", stream: true, messages: [] }, new AbortController().signal);
assert.ok(served.ok);
assert.deepEqual(served.attempts.map(item => [item.provider, item.status]), [["gemini", 502], ["cerebras", 200]]);
assert.equal(opened('data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n'), undefined, "a role-only chunk is not an answer yet");
assert.equal(opened('data: {"choices":[{"delta":{"tool_calls":[{"index":0}]}}]}\n\n'), "content");
assert.deepEqual(opened('data: {"choices":[{"delta":{"reasoning":"error"}}]}\n\ndata: {"error":{"message":"Invalid tool"}}\n'), { error: "Invalid tool" });
assert.deepEqual(opened('data: {"choices":[{"delta":{"reasoning_content":"wait"}}]}\n\ndata: [DONE]\n'), { error: "The provider sent an empty reply." });
assert.equal(opened('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\ndata: {"error":{"message":"late"}}\n'), "content");

// 3. a provider that refuses an unknown field is asked again with only the basics
const picky = await fake((body, response) => body.frequency_penalty !== undefined
  ? response.writeHead(400, { "content-type": "application/json" }).end('{"error":{"message":"Unrecognized request argument: frequency_penalty"}}')
  : sse(response, "ok"));
groq.baseUrl = picky.url;
await poolRequest({ op: "pool-set", provider: "groq", key: "gsk_test_key_2" });
await poolRequest({ op: "pool-order", order: ["groq", "cerebras"] });
served = await serve("free", { model: "free", stream: true, frequency_penalty: 0, messages: [] }, new AbortController().signal);
assert.ok(served.ok);
assert.equal(served.route.provider.id, "groq");
assert.equal(picky.hits.length, 2);

// 4. what is left, from each provider's own headers
const left = leftFromHeaders(new Headers({ "x-ratelimit-limit-requests-day": "14400", "x-ratelimit-remaining-requests-day": "14390",
  "x-ratelimit-limit-tokens-minute": "60000", "x-ratelimit-remaining-tokens-minute": "1200", "x-ratelimit-reset-tokens-minute": "7.66s" }));
assert.equal(left[0].label, "tokens this minute", "the scarcest one comes first");
assert.equal(left[1].remaining, 14390);
assert.ok(left[0].resetAt! > Date.now() + 7000);
assert.equal(restFor(429, new Headers({ "x-ratelimit-reset-requests": "1m30s" }), 0), 90_000);
assert.equal(restFor(429, new Headers({ "retry-after": "5" }), 3), 5000);
assert.equal(restFor(503, undefined, 2), 40_000);
assert.equal(shape({ messages: [{ role: "developer", content: "x" }], seed: 1 }, { provider: { id: "zai" }, model: "m" }, true).seed, undefined);

// 4a. a route's output limit is read from its refusal and used at once
assert.equal(outputCap("`max_tokens` must be less than or equal to `16384`"), 16384);
const capping = await fake((body, response) => Number(body.max_tokens) > 16384
  ? response.writeHead(400, { "content-type": "application/json" }).end('{"error":{"message":"`max_tokens` must be less than or equal to `16384`"}}')
  : sse(response, "capped ok"));
const savedUrl = groq.baseUrl; groq.baseUrl = capping.url;
served = await serve("free", { model: "free", stream: true, max_tokens: 32000, messages: [] }, new AbortController().signal);
assert.ok(served.ok && served.route.provider.id === "groq");
assert.equal(capping.hits.at(-1)!.max_tokens, 16384);
served = await serve("free", { model: "free", stream: true, max_tokens: 32000, messages: [] }, new AbortController().signal);
assert.equal(served.attempts.length, 1, "the cap is remembered");
groq.baseUrl = savedUrl; capping.close();

// 4b. today's free models are ranked by the catalog's preferences; speech and embedding models are left out
const ranked = rankModels(groq, [{ id: "whisper-large-v3" }, { id: "allam-2-7b" }, { id: "qwen/qwen3.8-27b", context: 131072 }, { id: "openai/gpt-oss-120b" }, { id: "meta-llama/llama-prompt-guard-2-22m" }]);
assert.deepEqual(ranked.map(item => item.id), ["openai/gpt-oss-120b", "qwen/qwen3.8-27b"]);
assert.equal(ranked[0].name, "GPT-OSS 120B");

// 4c. the second message of a chat that used tools replays the first one: the thinking the provider
// streamed back, and tool calls whose arguments never parsed, are what the next provider refuses.
const history = () => structuredClone([
  { role: "system", content: "be brief" },
  { role: "user", content: "find keyboards" },
  { role: "assistant", content: "", reasoning_content: "I will search", reasoning_details: [{ id: "d" }], thinking: "hmm",
    tool_calls: [{ id: "call-1", type: "function", function: { name: "web_search", arguments: '{"query":"keyboards"}' }, thoughtSignature: "sig" }] },
  { role: "tool", tool_call_id: "call-1", content: "8 results" },
  { role: "assistant", content: null, reasoning: "more", tool_calls: [
    { id: "call-2", type: "function", function: { name: "show_picks", arguments: { title: "Picks" } } },
    { type: "function", function: { name: "browser", arguments: "" } },
    { id: "call-3", type: "function", function: { name: "browse", arguments: '{"q":"broken' } }] },
  { role: "tool", tool_call_id: "call-2", content: "shown" },
  { role: "tool", content: "clicked" },
  { role: "user", content: "which is quietest" },
]) as Record<string, any>[];
const paired = (messages: Record<string, any>[]) => {
  for (const [at, message] of messages.entries()) {
    for (const call of message.tool_calls ?? [])
      assert.ok(messages.slice(at + 1).some(item => item.role === "tool" && item.tool_call_id === call.id), `tool call ${call.id ?? "(none)"} has no answer`);
    if (message.role === "tool")
      assert.ok(messages.slice(0, at).some(item => (item.tool_calls ?? []).some((call: { id?: string }) => call.id === message.tool_call_id)), `the result ${message.tool_call_id ?? "(none)"} has no call`);
  }
};
const shaped = shape({ model: "free", messages: history() }, { provider: { id: "groq" }, model: "m" }).messages as Record<string, any>[];
assert.deepEqual(shaped.map(item => item.role), ["system", "user", "assistant", "tool", "assistant", "tool", "tool", "user"], "the same messages, in the same order");
assert.ok(!shaped.some(item => ["reasoning_content", "reasoning", "reasoning_details", "thinking"].some(field => field in item)), "thinking does not go back to a provider that refuses it");
assert.deepEqual(shaped[2].tool_calls[0].function.arguments, '{"query":"keyboards"}', "a call that was fine is sent as it came");
assert.equal(shaped[2].tool_calls[0].thoughtSignature, "sig", "shaping a good message leaves the rest of it alone");
assert.equal(shaped[4].tool_calls.length, 2, "a tool call no result answers is not replayed");
assert.deepEqual(shaped[4].tool_calls.map(call => call.function.arguments), ['{"title":"Picks"}', "{}"], "arguments reach the provider as a JSON object string");
assert.ok(shaped[4].tool_calls.every(call => typeof call.id === "string" && call.id.length > 0), "every replayed tool call has an id");
paired(shaped);
const kept = shape({ model: "free", messages: history() }, { provider: { id: "deepseek" }, model: "m" }).messages as Record<string, any>[];
assert.equal(kept[2].reasoning_content, "I will search", "DeepSeek and Moonshot thinking modes want their reasoning back on tool turns");
paired(kept);

// 4d. the two refusals the pool hit in a real chat, asked of a provider that checks them
const strictHistory = await fake((body, response) => {
  const messages = body.messages as Record<string, any>[];
  if (messages.some(message => message.role === "assistant" && ("reasoning_content" in message || "reasoning_details" in message)))
    return response.writeHead(400, { "content-type": "application/json" }).end('{"error":{"message":"\'messages.2\' : for \'role:assistant\' the following must be satisfied[(\'messages.2\' : property \'reasoning_content\' is unsupported)]"}}');
  const calls = messages.flatMap(message => message.tool_calls ?? []);
  if (calls.some(call => { try { const back = JSON.parse(call.function.arguments); return typeof back !== "object" || back === null || Array.isArray(back); } catch { return true; } }))
    return response.writeHead(400, { "content-type": "application/json" }).end('{"error":{"message":"invalid tool call provided in messages[5].tool_calls[0]: function arguments could not be parsed"}}');
  sse(response, "history ok");
});
for (const item of [groq, cerebras]) item.baseUrl = strictHistory.url;
await poolRequest({ op: "pool-set", provider: "groq", key: "gsk_test_history" });
await poolRequest({ op: "pool-set", provider: "cerebras", key: "csk_test_history" });
await poolRequest({ op: "pool-order", order: ["groq", "cerebras"] });
const second = await serve("free", { model: "free", stream: true, messages: history() }, new AbortController().signal);
assert.equal(second.ok && second.route.provider.id, "groq", `a chat that used tools must answer again: ${second.ok ? "" : second.error}`);
assert.equal(strictHistory.hits.length, 1, "the repaired history needs no second try");
paired(strictHistory.hits[0].messages as Record<string, any>[]);
strictHistory.close();

// 4e. a field a provider only refuses on messages comes back out on the strict try, so one odd
// field does not exhaust the pool
const fussy = await fake((body, response) => (body.messages as Record<string, any>[]).some(message => "attachments" in message)
  ? response.writeHead(400, { "content-type": "application/json" }).end('{"error":{"message":"messages.1.property \'attachments\' unsupported"}}')
  : sse(response, "strict ok"));
groq.baseUrl = fussy.url;
await poolRequest({ op: "pool-set", provider: "groq", key: "gsk_test_fussy" });
const fussed = await serve("free", { model: "free", stream: true, messages: [{ role: "user", content: "hi" },
  { role: "assistant", content: "there", attachments: [{ name: "a.txt" }] }] }, new AbortController().signal, ["groq"]);
assert.ok(fussed.ok, fussed.ok ? "" : fussed.error);
assert.equal(fussy.hits.length, 2, "the route is asked once more with the strict shape before it rests");
assert.ok(!fussy.hits[1].messages.some((message: Record<string, unknown>) => "attachments" in message), "the strict shape strips what messages carry");
fussy.close();

const cohere = poolCatalog.find(item => item.id === "cohere")!;
const cohereCap = "too many tokens: max tokens must be less than or equal to 8192, the maximum output length for this model - received 16384.";
const cohereCapping = await fake((body, response) => Number(body.max_tokens) > 8192
  ? response.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: cohereCap } }))
  : sse(response, "capped ok"));
cohere.baseUrl = cohereCapping.url;
await poolRequest({ op: "pool-set", provider: "cohere", key: "co_test_key" });
const cohereModel = cohere.models[0].id;
const cappedReply = await serve("free", { model: "free", stream: true, max_tokens: 16_384, messages: [] }, new AbortController().signal, ["cohere"]);
cohereCapping.close();
assert.deepEqual({ cap: outputCap(cohereCap), route: cappedReply.ok && cappedReply.route.model,
  attempts: cappedReply.attempts.map(item => [item.model, item.status]), sent: cohereCapping.hits.map(body => body.max_tokens) },
{ cap: 8192, route: cohereModel, attempts: [[cohereModel, 400], [cohereModel, 200]], sent: [16_384, 8192] });

// 4f. when every route refuses the history the chat gets one plain line, not a provider body
const refusing = await fake((_, response) => response.writeHead(400, { "content-type": "application/json" })
  .end('{"error":{"message":"\'messages.2\' : property \'reasoning_content\' is unsupported"}}'));
groq.baseUrl = refusing.url; cohere.baseUrl = refusing.url;
await poolRequest({ op: "pool-set", provider: "cohere", key: "co_test_key" });
await poolRequest({ op: "pool-order", order: ["groq", "cohere"] });
const spent = await serve("free", { model: "free", stream: true, messages: history() }, new AbortController().signal, ["groq", "cohere"]);
assert.equal(spent.ok, false);
const line = spent.ok ? "" : spent.error;
assert.equal(line, "No free provider could answer this chat. Groq and Cohere refused the conversation history (400).");
assert.ok(!line.includes("reasoning_content") && !line.includes("\n"), "one plain line, no provider body");
refusing.close();
groq.baseUrl = picky.url; cerebras.baseUrl = good.url;
await poolRequest({ op: "pool-set", provider: "groq", key: "gsk_test_key_3", models: ["openai/gpt-oss-120b"] });
await poolRequest({ op: "pool-set", provider: "cerebras", key: "csk_test_key_2" });
await poolRequest({ op: "pool-order", order: ["cerebras", "groq"] });

// 4g. the failed task sentence: who refused, read from the pool's own log, and the way out
const freshStart = async () => { await new Promise(resolve => setTimeout(resolve, 2)); return Date.now(); };
const attempt = (provider: string, model: string, status: number) => ({ provider, model, status, ms: 9, error: "private body" });
{
  const paid = [{ id: "openai", name: "OpenAI", subscription: false, gateway: "http://127.0.0.1:1/v1", models: [{ id: "gpt-6-luna", name: "GPT-6 Luna", context: 128_000 }] },
    { id: "anthropic", name: "Anthropic", subscription: true, models: [{ id: "claude-sonnet-5-5", name: "Sonnet", context: 200_000 }] }];
  setPaid(paid);
  const out = "or choose another model in Ryoni Settings › Oni Vision.";
  let began = await freshStart();
  logDirect("paid", [attempt("openai", "gpt-6-luna", 402)], false);
  assert.equal(taskFailure("paid", began), `Ryoni Paid did not take this task. OpenAI needs credit. Check its key and credit in Settings › Models, ${out}`, "402 names the way out by its key");
  assert.ok(!taskFailure("paid", began).includes("private body"), "the provider's own text never reaches the sentence");
  began = await freshStart();
  logDirect("paid", [attempt("openai", "gpt-6-luna", 401)], false);
  assert.equal(taskFailure("paid", began), `Ryoni Paid did not take this task. OpenAI refused the key. Check its key and credit in Settings › Models, ${out}`, "401 likewise");
  began = await freshStart();
  logDirect("paid", [attempt("openai", "gpt-6-luna", 402), attempt("anthropic", "claude-sonnet-5-5", 403)], false);
  assert.equal(taskFailure("paid", began), `Ryoni Paid did not take this task. OpenAI needs credit; Anthropic refused the key. Check their keys and credit in Settings › Models, ${out}`, "two: their keys, in the order asked");
  began = await freshStart();
  logDirect("paid", [attempt("openai", "gpt-6-luna", 500)], false);
  assert.equal(taskFailure("paid", began), `Ryoni Paid did not take this task. OpenAI had a server error. Try again later, ${out}`, "500: try again later");
  assert.equal(taskFailure("paid", began, true), `Ryoni Paid did not finish this task. OpenAI had a server error. Try again later, ${out}`, "a task that took a step did not finish it");
  began = await freshStart();
  logDirect("paid", [attempt("anthropic", "claude-sonnet-5-5", 402)], false);
  logDirect("paid", [attempt("openai", "gpt-6-luna", 400), attempt("anthropic", "claude-sonnet-5-5", 401)], false);
  assert.equal(taskFailure("paid", began), `Ryoni Paid did not take this task. Anthropic refused the key; OpenAI returned 400. Check their keys and credit in Settings › Models, ${out}`, "each provider once, with its last reason");
  assert.equal(taskFailure("paid", began, true), `Ryoni Paid did not finish this task. Anthropic refused the key; OpenAI returned 400. Check their keys and credit in Settings › Models, ${out}`, "the same after a step");
  // nothing answered since the request began: the standing sentence, and the failures of an earlier request stay out of it
  began = await freshStart();
  assert.equal(taskFailure("paid", began), `Ryoni Paid did not take this task. None of your paid providers answered. Try again later, ${out}`, "no reason known");
  assert.equal(taskFailure("paid", began, true), `Ryoni Paid did not finish this task. None of your paid providers answered. Try again later, ${out}`, "no reason known, after a step");
  began = await freshStart();
  logDirect("free", [attempt("groq", "llama-3.3-70b", 429), attempt("cerebras", "gpt-oss-120b", 401)], false);
  assert.equal(taskFailure("free", began), `Ryoni Free did not take this task. Groq ran out of requests for now; Cerebras refused the key. Try again later, ${out}`, "free never asks for keys");
  began = await freshStart();
  logDirect("free", [attempt("cerebras", "gpt-oss-120b", 200)], true);
  assert.equal(taskFailure("free", began), `Ryoni Free did not take this task. None of the free providers answered. Try again later, ${out}`, "a request that answered is no reason");
  setPaid([]);
}
// 5. through the gateway: a client with the pool key gets the stream and usage is counted; others are refused
cerebras.baseUrl = limited.url;
await poolRequest({ op: "pool-order", order: ["cerebras", "groq"] });
const url = await startPool();
const token = readPool().token;
const refused = await fetch(`${url}/chat/completions`, { method: "POST", headers: { authorization: "Bearer nope" }, body: "{}" });
assert.equal(refused.status, 401);
const reply = await fetch(`${url}/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  body: JSON.stringify({ model: "free", stream: true, messages: [{ role: "user", content: "hi" }] }) });
assert.equal(reply.status, 200);
const text = await reply.text();
assert.match(text, /hello from|"ok"/);
assert.match(text, /\[DONE\]/);
assert.match(text.split("\n")[0], /"model":"pool:groq\/[^"]+","choices":\[\]/, "the first chunk names the route that answered");
assert.equal(routeLabel("pool:groq/openai/gpt-oss-120b"), "Groq · GPT-OSS 120B · free", "a free route says which model answered and that it cost nothing");
assert.equal(routeLabel("pool:kilo/kilo-auto/free"), "Kilo Gateway · free", "a one-model route does not repeat itself");
assert.equal(routeLabel("pool:deepseek/deepseek-flash"), "DeepSeek · deepseek-flash · paid key", "a route outside the free catalog is one of the owner's keys");
assert.equal(routeLabel("pool:ember/ember"), "Ryoku Ember · your plan", "an old chat Ember answered through the pool still says so");
assert.deepEqual(["unsloth/Qwen3-VL-8B-Instruct-GGUF:Q4_K_M", "ollama/library/qwen3:8b", "file:My-model"].map(id => modelLabel("this-computer", id)), ["Qwen3 VL 8B Instruct", "qwen3:8b", "My-model"]);
assert.equal(modelLabel("pool", "auto"), "Ryoni Auto", "the pool model a chat chose is not a route that answered");
// The reply line cuts the middle part, so the model and the cost stay separate.
assert.deepEqual(routeParts("pool:groq/openai/gpt-oss-120b"), { provider: "Groq", model: "GPT-OSS 120B", cost: "free" });
// a saved reply shows the route that answered, while the chat keeps Ryoni Free as its model
const saved = transcriptEntry({ type: "message", id: "r", message: { role: "assistant", provider: "ryoni", model: "pool/free", responseModel: "pool:groq/openai/gpt-oss-120b",
  content: [{ type: "text", text: "hi" }], timestamp: 1 } }, "test", 0);
assert.equal(saved?.type === "message" && saved.value.model?.id, "pool:groq/openai/gpt-oss-120b");
assert.equal(reply.headers.get("x-ryoni-provider"), "groq");
assert.equal(reply.headers.get("x-ryoni-attempts"), "3");
const models = await (await fetch(`${url}/models`, { headers: { authorization: `Bearer ${token}` } })).json() as { data: { id: string }[] };
assert.ok(models.data.some(item => item.id === "free"));
const { pool } = await poolRequest({ op: "pool" });
assert.ok(pool!.log[0].ok && pool!.log[0].output === 3, "the gateway reads usage from the stream's last chunk");
assert.equal(pool!.totals.rescued, 1, "a request another provider finished counts as rescued");
assert.deepEqual(pool!.log[0].attempts.map(item => item.provider), ["cerebras", "cerebras", "groq"]);
assert.equal(pool!.members.find(item => item.id === "cerebras")!.state, "cooling");
const groqStatus = pool!.members.find(item => item.id === "groq")!;
assert.equal(groqStatus.state, "ready");
assert.equal(groqStatus.left?.[0].remaining, 990);

// 5b. a keyless provider is off until the owner turns it on, then needs no key
const kilo = poolCatalog.find(item => item.id === "kilo")!;
kilo.baseUrl = good.url;
assert.equal((await poolRequest({ op: "pool" })).pool!.members.find(item => item.id === "kilo")!.state, "off");
await poolRequest({ op: "pool-set", provider: "kilo", on: true });
await poolRequest({ op: "pool-order", order: ["kilo"] });
served = await serve("free", { model: "free", stream: true, messages: [] }, new AbortController().signal);
assert.ok(served.ok && served.route.provider.id === "kilo" && served.route.key === "");
await poolRequest({ op: "pool-set", provider: "kilo", on: false });

// 5c. a route that said a request is too large is skipped for requests that size, smaller ones still go there
const small = await fake((body, response) => JSON.stringify(body.messages).length > 2000
  ? response.writeHead(413, { "content-type": "application/json" }).end('{"error":{"message":"Request too large for model: tokens per minute (TPM): Limit 8000"}}')
  : sse(response, "small ok"));
const roomy = await fake((_, response) => sse(response, "roomy ok"));
groq.baseUrl = small.url; cerebras.baseUrl = roomy.url;
await poolRequest({ op: "pool-set", provider: "groq", key: "gsk_test_key_3", models: ["openai/gpt-oss-120b"] });
await poolRequest({ op: "pool-set", provider: "cerebras", key: "csk_test_key_2" });
await poolRequest({ op: "pool-order", order: ["groq", "cerebras"] });
const big = [{ role: "user", content: "x".repeat(5000) }];
served = await serve("free", { model: "free", stream: true, messages: big }, new AbortController().signal);
assert.deepEqual(served.attempts.map(item => [item.provider, item.status]), [["groq", 413], ["cerebras", 200]]);
served = await serve("free", { model: "free", stream: true, messages: big }, new AbortController().signal);
assert.deepEqual(served.attempts.map(item => item.provider), ["cerebras"], "the too-small route is not tried again at that size");
served = await serve("free", { model: "free", stream: true, messages: [{ role: "user", content: "hi" }] }, new AbortController().signal);
assert.equal(served.ok && served.route.provider.id, "groq", "a small request still goes first to Groq");

// 5d. a provider whose headers say the window is spent rests until it refills, before any 429
const last = await fake((_, response) => {
  response.writeHead(200, { "content-type": "text/event-stream", "x-ratelimit-limit-requests-day": "100", "x-ratelimit-remaining-requests-day": "0", "x-ratelimit-reset-requests-day": "3600" });
  response.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "last one" } }] })}\n\ndata: [DONE]\n\n`);
});
groq.baseUrl = last.url;
served = await serve("free", { model: "free", stream: true, messages: [] }, new AbortController().signal);
assert.equal(served.ok && served.route.provider.id, "groq");
served = await serve("free", { model: "free", stream: true, messages: [] }, new AbortController().signal);
assert.equal(served.ok && served.route.provider.id, "cerebras", "the spent provider is passed over without asking it");
assert.equal((await poolRequest({ op: "pool" })).pool!.members.find(item => item.id === "groq")!.state, "cooling");

// 5e. Anthropic's Messages API: Claude Code's requests and its tool calls go through the same pool
const tooler = await fake((body, response) => {
  tooler.last = body;
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const delta of [{ content: "Let me look." }, { tool_calls: [{ index: 0, id: "call_1", function: { name: "Read", arguments: '{"path":' } }] }, { tool_calls: [{ index: 0, function: { arguments: '"a.txt"}' } }] }])
    response.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
  response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\n`);
  response.end(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 40, completion_tokens: 9 } })}\n\ndata: [DONE]\n\n`);
}) as Awaited<ReturnType<typeof fake>> & { last?: Record<string, unknown> };
cerebras.baseUrl = tooler.url;
await poolRequest({ op: "pool-order", order: ["cerebras"] });
const messagesReply = await fetch(`${url.replace(/\/v1$/, "")}/v1/messages`, { method: "POST", headers: { "x-api-key": token, "content-type": "application/json", "anthropic-version": "2023-06-01" },
  body: JSON.stringify({ model: "claude-sonnet-4-6", stream: true, max_tokens: 100, system: [{ type: "text", text: "Be brief." }],
    tools: [{ name: "Read", description: "Read a file", input_schema: { type: "object", properties: { path: { type: "string" } } } }],
    messages: [{ role: "user", content: "read a.txt" }, { role: "assistant", content: [{ type: "tool_use", id: "t0", name: "Read", input: { path: "b.txt" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t0", content: "bee" }, { type: "text", text: "now a.txt" }] }] }) });
assert.equal(messagesReply.status, 200);
const events = (await messagesReply.text()).split("\n").filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6)));
assert.deepEqual(events.map(item => item.type), ["message_start", "content_block_start", "content_block_delta", "content_block_stop", "content_block_start",
  "content_block_delta", "content_block_delta", "content_block_stop", "message_delta", "message_stop"]);
assert.equal(events[4].content_block.name, "Read");
assert.equal(events[5].delta.partial_json + events[6].delta.partial_json, '{"path":"a.txt"}');
assert.equal(events[8].delta.stop_reason, "tool_use");
const sent = tooler.last!.messages as { role: string; content?: unknown; tool_call_id?: string; tool_calls?: unknown[] }[];
assert.deepEqual(sent.map(item => item.role), ["system", "user", "assistant", "tool", "user"], "tool results become tool messages before the user's text");
assert.equal(sent[3].tool_call_id, "t0");
assert.equal((tooler.last!.tools as { function: { name: string } }[])[0].function.name, "Read");
const counted = await (await fetch(`${url.replace(/\/v1$/, "")}/v1/messages/count_tokens`, { method: "POST", headers: { "x-api-key": token },
  body: JSON.stringify({ messages: [{ role: "user", content: "hello there" }] }) })).json() as { input_tokens: number };
assert.ok(counted.input_tokens > 0);

// 5b. a chat keeps the route that answered it, as long as that route is not resting
for (const item of [groq, cerebras]) item.baseUrl = good.url;
await poolRequest({ op: "pool-order", order: ["cerebras", "groq"] });
await poolRequest({ op: "pool-set", provider: "cerebras", key: "csk_test_key_2" });
served = await serve("free", { model: "free", stream: true, messages: [] }, new AbortController().signal, ["groq"], "chat-1");
assert.ok(served.ok && served.route.provider.id === "groq");
served = await serve("free", { model: "free", stream: true, messages: [] }, new AbortController().signal, undefined, "chat-1");
assert.ok(served.ok && served.route.provider.id === "groq", "the chat stays on its route");
served = await serve("free", { model: "free", stream: true, messages: [] }, new AbortController().signal, undefined, "chat-2");
assert.ok(served.ok && served.route.provider.id === "cerebras", "another chat starts at the top of the order");

const plainTurn = { model: "free", stream: true, messages: [{ role: "system", content: "Use the tools when needed." }] };
const toolTurn = { ...plainTurn, tools: [{ type: "function", function: { name: "write", parameters: { type: "object" } } }] };
await test("free routes keep the system prompt and tools in both shapes", () => {
  for (const provider of poolCatalog) for (const model of provider.models) for (const strict of [false, true]) {
    const body = shape(structuredClone(toolTurn), { provider, model: model.id }, strict);
    const label = `${provider.id}/${model.id}, strict=${strict}`;
    assert.deepEqual(body.messages, plainTurn.messages, label);
    assert.deepEqual(body.tools, toolTurn.tools, label);
    assert.ok(!Object.hasOwn(body, "tool_choice"), label);
  }
});

await test("a route marked for prose goes last only on turns with tools", async () => {
  await poolRequest({ op: "pool-order", order: ["groq", "cerebras"] });
  const groqRoute = `groq/${groq.models[0].id}`;
  poolAvoid("chat-1", `pool:${groqRoute}`);
  const send = (body: typeof plainTurn, session: string, only?: string[]) => serve("free", body, new AbortController().signal, only, session);
  const next = await send(toolTurn, "chat-1");
  const plain = await send(plainTurn, "chat-3");
  const stickyPlain = await send(plainTurn, "chat-1", ["groq"]);
  const afterSticky = await send(toolTurn, "chat-1");
  const fallback = await send(toolTurn, "chat-1", ["groq"]);
  assert.deepEqual([next, plain, stickyPlain, afterSticky, fallback].map(reply => reply.ok && reply.route.provider.id),
    ["cerebras", "groq", "groq", "cerebras", "groq"]);
});

await test("a requested tool choice is sent once and is dropped on a strict retry", async t => {
  const rejectsChoice = await fake((body, response) => body.tool_choice === "required"
    ? response.writeHead(400, { "content-type": "application/json" }).end('{"error":{"message":"tool_choice required is not supported"}}')
    : sse(response, "ok"));
  t.after(() => { rejectsChoice.close(); cerebras.baseUrl = good.url; });
  const groqRoute = `groq/${groq.models[0].id}`;
  const send = (body: typeof plainTurn, session: string) => serve("free", body, new AbortController().signal, ["cerebras"], session);
  poolAvoid("force-once", groqRoute, true);
  for (const body of [plainTurn, toolTurn, toolTurn]) await send(body, "force-once");
  const choices = good.hits.slice(-3).map(body => body.tool_choice);
  cerebras.baseUrl = rejectsChoice.url;
  poolAvoid("force-retry", groqRoute, true);
  const retried = await send(toolTurn, "force-retry");
  assert.deepEqual({ choices, retryChoices: rejectsChoice.hits.map(body => body.tool_choice), statuses: retried.attempts.map(item => item.status) },
    { choices: [undefined, "required", undefined], retryChoices: ["required", undefined], statuses: [400, 200] });
});

// The build nudge marks the turn before it sends. When the send fails, nothing consumes the mark.
await test("a forced tool turn is dropped when the nudge never reached the pool", async () => {
  const groqRoute = `groq/${groq.models[0].id}`;
  const before = good.hits.length;
  poolAvoid("force-clear", groqRoute, true);
  poolForceClear("force-clear");
  await serve("free", toolTurn, new AbortController().signal, ["cerebras"], "force-clear");
  assert.deepEqual(good.hits.slice(before).map(body => body.tool_choice), [undefined], "the next tool turn asks nothing special");
});
await poolRequest({ op: "pool-order", order: ["cerebras", "groq"] });

// A provider can return HTTP 200, stream reasoning and then reject its own tool call.
// Continue the same model request, including the tool result the bot already obtained.
const delayed = await fake((_, res) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.write('data: {"choices":[{"delta":{"reasoning":"first"}}]}\r\n\r\ndata: {"choices":[{"delta":{"cont');
  setTimeout(() => res.end('ent":"second"}}]}\r\n\r\ndata: [DONE]\r\n\r\n'), 15);
});
cerebras.baseUrl = delayed.url;
const streamed = await fetch(`${url}/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${token}` },
  body: JSON.stringify({ model: "auto~cerebras,groq", messages: [], stream: true }) });
assert.equal(streamed.headers.get("x-ryoni-provider"), "cerebras");
assert.match(await streamed.text(), /first[\s\S]*second/);
const cancelled = AbortSignal.abort();
await assert.rejects(serve("auto", { model: "auto", stream: true, messages: [] }, cancelled, ["cerebras"]), { name: "AbortError" });
assert.equal(delayed.hits.length, 1);
delayed.close();

const malformed = await fake((_, res) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.write('data: {"choices":[{"delta":{"reasoning":"discard me"}}]}\n\ndata: {"cho');
  setTimeout(() => res.end('ices":[{"delta":{"reasoning_content":"still thinking"}}]}\n\ndata: {"error":{"message":"Tool call validation failed: invalid tool name"}}\n\ndata: [DONE]\n\n'), 15);
});
cerebras.baseUrl = malformed.url;
const messages = [{ role: "user", content: "Check the list" }, { role: "assistant", tool_calls: [{ id: "read-1", type: "function",
  function: { name: "read", arguments: "{}" } }] }, { role: "tool", tool_call_id: "read-1", content: "[]" }];
const recovered = await fetch(`${url}/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${token}` },
  body: JSON.stringify({ model: "auto~cerebras,groq", messages, stream: true }) });
const recoveredText = await recovered.text();
assert.equal(recovered.headers.get("x-ryoni-provider"), "groq", "reasoning alone must not commit the response");
assert.doesNotMatch(recoveredText, /discard me|still thinking|validation failed/);
assert.match(recoveredText, /hello from/);
assert.deepEqual(good.hits.at(-1)?.messages, messages);
const rescued = (await poolRequest({ op: "pool" })).pool!.log[0];
assert.deepEqual(rescued.attempts.map(item => [item.provider, item.status]), [["cerebras", 502], ["groq", 200]]);
assert.equal(rescued.ok, true);
assert.equal(rescued.output, 3);
malformed.close();
cerebras.baseUrl = good.url;
await poolRequest({ op: "pool-set", provider: "cerebras", key: "csk_test_key_2" });

// 7. subscriptions are called directly: the chain hands them to their own client, never the gateway
setPaid([{ id: "anthropic", name: "Anthropic", subscription: true, models: [{ id: "claude-sonnet-5-5", name: "Sonnet", context: 200_000, image: true }] },
  { id: "deepseek", name: "DeepSeek", subscription: false, gateway: good.url, models: [{ id: "deepseek-flash", name: "Flash", context: 128_000, image: true }] }]);
for (const item of [groq, cerebras]) item.baseUrl = good.url;
setupPool(dir, async id => id === "deepseek" ? "sk-test-key" : undefined);
await poolRequest({ op: "pool-set", provider: "anthropic", on: true });
await poolRequest({ op: "pool-set", provider: "deepseek", on: true });
await assert.rejects(poolRequest({ op: "pool-set", provider: "anthropic", direct: false }), /only be called directly/);
await poolRequest({ op: "pool-order", order: ["cerebras", "anthropic", "deepseek", "groq"] });
// members without a key may ride along in a gateway step: the gateway skips them
const chain = poolChain("auto");
assert.deepEqual(chain.slice(0, 2), [{ kind: "gateway", only: ["cerebras"] }, { kind: "direct", provider: "anthropic", model: "claude-sonnet-5-5" }]);
assert.deepEqual(chain[2].kind === "gateway" && chain[2].only.slice(0, 2), ["deepseek", "groq"]);
assert.equal(chain.length, 3);
// a task asks the members it began with and nobody else: not one turned on later, and not one that is called in the other way now
assert.deepEqual(poolMembers("paid"), { anthropic: true, deepseek: false });
assert.deepEqual(poolChain("paid", { deepseek: false }), [{ kind: "gateway", only: ["deepseek"] }], "written out by name");
assert.deepEqual(poolChain("paid", { anthropic: true, deepseek: true }), [{ kind: "direct", provider: "anthropic", model: "claude-sonnet-5-5" }]);
assert.deepEqual(poolChain("paid", {}), [], "nobody is not everybody");
await poolRequest({ op: "pool-set", provider: "anthropic", on: false });
assert.deepEqual(poolChain("paid", { anthropic: true, deepseek: false }), [{ kind: "gateway", only: ["deepseek"] }], "one turned off is gone, and the rest is still written out");
await poolRequest({ op: "pool-set", provider: "anthropic", on: true });
// 7a. in a chosen Ryoni Paid a picture needs a yes of its own
const sight = (provider: string) => provider === "deepseek";
await poolRequest({ op: "pool-set", provider: "deepseek", models: ["deepseek-flash", "deepseek-chat"] });
assert.deepEqual(poolChain("paid", undefined, sight), [{ kind: "direct", provider: "anthropic", model: "claude-sonnet-5-5", picture: false },
  { kind: "direct", provider: "deepseek", model: "deepseek-flash" }, { kind: "gateway", only: ["deepseek"] }],
  "a subscription without its own yes answers with text only, and the models that do not read pictures stay at the gateway");
await poolRequest({ op: "pool-set", provider: "deepseek", direct: true, models: ["deepseek-flash"] });
assert.deepEqual(poolChain("paid", undefined, sight), [{ kind: "direct", provider: "anthropic", model: "claude-sonnet-5-5", picture: false },
  { kind: "direct", provider: "deepseek", model: "deepseek-flash" }], "a member its own client calls is asked once");
await poolRequest({ op: "pool-set", provider: "deepseek", direct: false });
assert.deepEqual(poolChain("paid", undefined, sight), [{ kind: "direct", provider: "anthropic", model: "claude-sonnet-5-5", picture: false },
  { kind: "direct", provider: "deepseek", model: "deepseek-flash" }], "a member that gave every model away asks nothing at the gateway");
assert.deepEqual(poolReaders("paid", () => true, sight), [{ id: "pool.anthropic", name: "Anthropic", picture: true, asks: true }, { id: "pool.deepseek", name: "DeepSeek", picture: true }],
  "the page names each paid member, and the one whose picture waits for a yes");
await poolRequest({ op: "pool-order", order: ["deepseek", "cerebras", "anthropic", "groq"] });
assert.deepEqual(poolChain("paid", undefined, sight).map(step => step.kind === "direct" ? `${step.provider}/${step.model}${step.picture === false ? " text" : ""}` : `gateway:${step.only}`),
  ["deepseek/deepseek-flash", "anthropic/claude-sonnet-5-5 text"], "and its place stays in another order too");
await poolRequest({ op: "pool-order", order: ["cerebras", "anthropic", "deepseek", "groq"] });
assert.deepEqual(poolChain("auto", undefined, sight), poolChain("auto"), "the same rule asked of Ryoni Auto changes nothing");
const status = (await poolRequest({ op: "pool" })).pool!.members.find(item => item.id === "anthropic")!;
assert.ok(status.direct && status.subscription && !status.gateway, "a subscription shows as direct");
// the gateway serves only the members it was asked for
served = await serve("auto", { model: "auto", stream: true, messages: [] }, new AbortController().signal, ["deepseek"]);
assert.ok(served.ok && served.route.provider.id === "deepseek");

// a failing direct step moves on unseen; the chat keeps its pool model and learns who answered
const { createAssistantMessageEventStream } = await import("@earendil-works/pi-ai");
const target = { id: "auto", name: "Auto", api: "openai-completions", provider: "pool", baseUrl: url } as never;
const calls: string[] = [], given: [string, number][] = [];
const answer = (text: string) => ({ role: "assistant", content: [{ type: "text", text }], api: "anthropic-messages", provider: "anthropic", model: "x", stopReason: "stop",
  usage: { input: 5, output: 2 }, timestamp: 0 }) as never;
const stream = (model: { id: string; provider: string }, context: unknown, options?: { onResponse?: (r: { status: number; headers: Record<string, string> }) => void; maxRetries?: number; apiKey?: string }) => {
  calls.push(`${model.provider}:${model.id}:${options?.maxRetries ?? "own"}:${options?.apiKey ?? "own key"}`);
  given.push([model.provider, JSON.stringify(context).split('"type":"image"').length - 1]);
  const out = createAssistantMessageEventStream();
  queueMicrotask(() => {
    if (model.provider === "anthropic") {
      options?.onResponse?.({ status: 429, headers: { "anthropic-ratelimit-unified-5h-utilization": "1", "anthropic-ratelimit-unified-5h-reset": "4102444800" } });
      out.push({ type: "thinking_delta", contentIndex: 0, delta: "discard me", partial: answer("") } as never);
      out.push({ type: "error", reason: "error", error: { ...answer(""), stopReason: "error", errorMessage: "rate limited" } });
    } else {
      out.push({ type: "text_delta", contentIndex: 0, delta: "hi", partial: answer("hi") } as never);
      out.push({ type: "done", reason: "stop", message: answer("hi") });
    }
    out.end();
  });
  return out;
};
const seen = [];
for await (const event of failover({ target, context: { messages: [] }, options: { apiKey: "pool-token" } as never, stream: stream as never,
  steps: [{ kind: "direct", provider: "anthropic", model: "claude-sonnet-5-5" }, { kind: "gateway", only: ["deepseek", "groq"] }],
  model: (provider, id) => ({ ...(target as object), provider, id }) as never, create: createAssistantMessageEventStream })) seen.push(event);
assert.deepEqual(calls, ["anthropic:claude-sonnet-5-5:0:own key", "pool:auto~deepseek,groq:own:pool-token"], "the subscription never gets the pool's token");
assert.deepEqual(seen.map(event => event.type), ["text_delta", "done"], "the failed attempt never reaches the chat");
// a step that carries no picture hands the client none, in the question or in a tool's answer: some send what they are given
const image = { type: "image", data: "x", mimeType: "image/png" };
const shot = { messages: [{ role: "user", content: [{ type: "text", text: "look" }, image] }, { role: "toolResult", toolCallId: "1", toolName: "look", isError: false, content: [image] }] } as never;
calls.length = given.length = 0;
for await (const event of failover({ target, context: shot, options: { apiKey: "pool-token" } as never, stream: stream as never,
  steps: [{ kind: "direct", provider: "anthropic", model: "claude-sonnet-5-5", picture: false }, { kind: "direct", provider: "deepseek", model: "deepseek-flash" }],
  model: (provider, id) => ({ ...(target as object), provider, id, input: ["text", "image"] }) as never, create: createAssistantMessageEventStream })) seen.push(event);
assert.deepEqual(given, [["anthropic", 0], ["deepseek", 2]], "the one without a yes is handed no picture, the one with it keeps its own");
const usage = (await poolRequest({ op: "pool" })).pool!.members.find(item => item.id === "anthropic")!;
assert.equal(usage.left?.[0]?.label, "% of the 5-hour window");
assert.equal(usage.left?.[0]?.remaining, 0);

// An abort or a failure after text or a tool has reached the caller must never replay the step.
for (const kind of ["aborted", "text_delta", "toolcall_start", "done"] as const) {
  let count = 0;
  const result = [];
  const once = () => {
    count++;
    const out = createAssistantMessageEventStream();
    out.push({ type: "thinking_delta", contentIndex: 0, delta: "progress", partial: answer("") } as never);
    if (kind === "text_delta" || kind === "toolcall_start") out.push({ type: kind, contentIndex: 1, delta: "hi", partial: answer("hi") } as never);
    if (kind === "done") out.push({ type: "done", reason: "stop", message: answer("ok") });
    else out.push({ type: "error", reason: kind === "aborted" ? "aborted" : "error", error: { ...answer(""), stopReason: "error", errorMessage: "interrupted" } });
    out.end();
    return out;
  };
  for await (const event of failover({ target, context: { messages: [] }, stream: once, steps: chain,
    model: () => target, create: createAssistantMessageEventStream })) result.push(event.type);
  assert.equal(count, 1);
  assert.deepEqual(result, kind === "aborted" ? ["error"] : kind === "done" ? ["thinking_delta", "done"] : ["thinking_delta", kind, "error"]);
}

// Cancellation also wins if the provider reports a generic connection error.
const cancel = new AbortController();
let contacts = 0;
const cancelledStream = failover({ target, context: { messages: [] }, steps: chain, model: () => target,
  options: { signal: cancel.signal }, create: createAssistantMessageEventStream, stream: () => {
    contacts++;
    const out = createAssistantMessageEventStream();
    cancel.abort();
    out.push({ type: "error", reason: "error", error: { ...answer(""), stopReason: "error", errorMessage: "Connection closed" } });
    out.end();
    return out;
  } });
assert.equal((await cancelledStream.result()).stopReason, "aborted");
assert.equal(contacts, 1);

// 7b. subscription windows read from Claude and ChatGPT headers
const windows = leftFromHeaders(new Headers({ "anthropic-ratelimit-unified-7d-utilization": "0.25", "x-codex-primary-used-percent": "40", "x-codex-primary-reset-after-seconds": "60" }));
assert.deepEqual(windows.map(row => [row.label, row.remaining]), [["% of the 5-hour window", 60], ["% of the weekly limit", 75]]);

// 7c. models.dev: OpenAI-compatible https providers (pi's own too, so their model lists can be topped up), tool-calling models, newest first
const trimmed = trimModelsDev({
  acme: { id: "acme", name: "Acme", npm: "@ai-sdk/openai-compatible", api: "https://api.acme.dev/v1/", models: {
    old: { id: "acme-1", name: "Acme 1", tool_call: true, release_date: "2025-01-01", limit: { context: 8000, output: 1000 } },
    new: { id: "acme-2", name: "Acme 2", tool_call: true, release_date: "2026-10-01", modalities: { input: ["text", "image"] } },
    chat: { id: "acme-chat", tool_call: false } } },
  "moonshotai-cn": { id: "moonshotai-cn", name: "Moonshot AI (China)", npm: "@ai-sdk/openai-compatible", api: "https://api.moonshot.cn/v1", models: {
    flash: { id: "kimi-k3.2-flash", name: "Kimi K3.2 Flash", tool_call: true, reasoning: true, release_date: "2026-12-22",
      reasoning_options: [{ type: "effort", values: ["low", "medium", "high", "xhigh", "max"] }],
      modalities: { input: ["text", "image", "video"] }, limit: { context: 1048576, output: 1048576 },
      cost: { input: 0.2991, output: 1.1966, cache_read: 0.006, cache_write: 0.2991 } } } },
  plain: { id: "plain", npm: "@ai-sdk/openai-compatible", api: "http://insecure.dev/v1", models: { a: { id: "a", tool_call: true } } },
  groq: { id: "groq", npm: "@ai-sdk/openai-compatible", api: "https://api.groq.com/openai/v1", models: { a: { id: "a", tool_call: true } } },
  other: { id: "other", npm: "@ai-sdk/anthropic", api: "https://other.dev", models: { a: { id: "a", tool_call: true } } },
});
assert.deepEqual(trimmed.map(item => [item.id, item.api, item.models.map(model => model.id)]),
  [["acme", "https://api.acme.dev/v1", ["acme-2", "acme-1"]], ["moonshotai-cn", "https://api.moonshot.cn/v1", ["kimi-k3.2-flash"]]]);
assert.equal(trimmed[0].models[0].image, true);
const kimi = trimmed[1].models[0];
assert.equal(kimi.image, true);
assert.deepEqual(kimi.efforts, ["low", "medium", "high", "xhigh", "max"]);
assert.deepEqual([kimi.cost.input, kimi.cost.output, kimi.cacheRead, kimi.cacheWrite], [0.2991, 1.1966, 0.006, 0.2991]);
assert.equal(kimi.toggle, undefined);
assert.deepEqual(newestFirst([{ id: "claude-sonnet-4-6" }, { id: "gpt-6" }, { id: "claude-sonnet-5-5" }, { id: "gpt-6.2" }]).map(item => item.id),
  ["gpt-6.2", "gpt-6", "claude-sonnet-5-5", "claude-sonnet-4-6"]);
// a paid provider without credit is not asked again at every step of a task because one behind it may see the screen
setPaid(["broke", "seer"].map(id => ({ id, name: id, subscription: false, gateway: good.url, models: [{ id: "m", name: "M", context: 128_000, image: true }] })));
for (const provider of ["broke", "seer"]) await poolRequest({ op: "pool-set", provider, on: true });
await poolRequest({ op: "pool-order", order: ["broke", "seer"] });
const seer = (provider: string) => provider === "seer", atSeer = { kind: "direct", provider: "seer", model: "m" }, atBroke = { kind: "gateway", only: ["broke"] };
assert.deepEqual(poolChain("paid", undefined, seer), [atBroke, atSeer]);
noteDirect("broke", "m", 402, undefined, 1, "no credit");
assert.deepEqual(poolChain("paid", undefined, seer), [atSeer, atBroke], "it waits at the end while it rests");
setPaid([]);
setupPool(dir, async () => undefined);

// 6. every provider failing ends in one clear error, not a hang
for (const item of [groq, cerebras, gemini]) item.baseUrl = limited.url;
served = await serve("free", { model: "free", stream: true, messages: [] }, new AbortController().signal);
assert.equal(served.ok, false);
assert.equal(served.ok === false && served.status, 429);
assert.match(served.ok === false ? served.error : "", / Try again in 2 minutes\.$/, "the chat can wait for the first one that is back");
// A limit without a time is Ryoni's own guess, and the chat has to know that it is one.
const silent = await fake((_, response) => response.writeHead(429, { "content-type": "application/json" }).end('{"error":{"message":"Too many requests"}}'));
gemini.baseUrl = silent.url;
await poolRequest({ op: "pool-set", provider: "gemini", key: "AIza-fresh" });
served = await serve("free", { model: "free", stream: true, messages: [] }, new AbortController().signal);
assert.match(served.ok === false ? served.error : "", / Try again in about 2 minutes\.$/);
silent.close();

const monthly = await fake((_, response) => response.writeHead(429, { "content-type": "application/json" })
  .end('{"error":{"message":"You are using a Trial key, which is limited to 1000 API calls / month"}}'));
cohere.baseUrl = monthly.url; cerebras.baseUrl = good.url;
await poolRequest({ op: "pool-set", provider: "cohere", key: "co_test_key", models: [cohereModel, "command-a-plus-05-2026"] });
await poolRequest({ op: "pool-set", provider: "cerebras", key: "csk_test_key_2" });
await poolRequest({ op: "pool-order", order: ["cohere", "cerebras"] });
const monthlyBody = { model: "free", stream: true, messages: [] };
served = await serve("free", monthlyBody, new AbortController().signal, ["cohere", "cerebras"]);
assert.deepEqual(served.attempts.map(item => [item.provider, item.status]), [["cohere", 429], ["cerebras", 200]]);
served = await serve("free", monthlyBody, new AbortController().signal, ["cohere", "cerebras"]);
assert.deepEqual(served.attempts.map(item => [item.provider, item.status]), [["cerebras", 200]]);
assert.equal(monthly.hits.length, 1);
monthly.close();

// 8. Ember works in Ryoni and Ryoku only: a pool.json that lists it loads, keeps everyone else, and never routes to it
const ember = await fake((_, response) => sse(response, "Ember answered"));
process.env.RYOKU_ACCOUNTS_URL = ember.url.replace(/\/v1$/, "");
const poolFile = join(dir, "pool.json"), prior = JSON.parse(readFileSync(poolFile, "utf8"));
writeFileSync(poolFile, JSON.stringify({ ...prior, order: ["ember", "deepseek", "groq", "cerebras"],
  members: { ember: { on: true, models: ["ember"] }, deepseek: { on: true, models: ["deepseek-flash"] }, groq: { key: "gsk_kept_key", on: false, models: ["kept"] } } }));
setupPool(dir, async id => id === "ember" ? "emb_fixture_key" : "sk-test-key");
setPaid([{ id: "ember", name: "Ember", subscription: false, gateway: ember.url, models: [{ id: "ember", name: "Ember", context: 272_000 }] }]);
const old = readPool();
assert.equal(old.token, prior.token, "other tools keep their key");
assert.deepEqual(old.order.slice(0, 3), ["deepseek", "groq", "cerebras"]);
assert.ok(!old.order.includes("ember"));
assert.deepEqual(Object.keys(old.members), ["deepseek", "groq"]);
assert.deepEqual([old.members.groq.key, old.members.groq.on, old.members.groq.models], ["gsk_kept_key", false, ["kept"]]);
await poolRequest({ op: "pool-set", provider: "ember", on: true }).catch(() => undefined);
await poolRequest({ op: "pool-order", order: ["ember", "deepseek"] });
assert.ok(!(await poolRequest({ op: "pool" })).pool!.members.some(item => item.id === "ember"), "Settings never lists it");
assert.equal(poolConfigured(), false);
assert.deepEqual(await poolModelsFor(), []);
assert.ok(!JSON.stringify(poolChain("auto")).includes("ember"));
const gateway = await startPool(), headers = { authorization: `Bearer ${old.token}`, "content-type": "application/json" };
for (const model of ["ember", "ember/ember", "pool/ember", "ryoni/ember", "auto", "paid", "free", "auto~ember", "paid~ember", "pool/paid~ember,deepseek"]) {
  const reply = await fetch(`${gateway}/chat/completions`, { method: "POST", headers, body: JSON.stringify({ model, stream: true, messages: [{ role: "user", content: "hi" }] }) });
  assert.ok(reply.status === 404 || reply.status === 503, `${model} answered ${reply.status}`);
  await reply.text();
}
for (const model of ["ember", "paid", "auto", "claude-sonnet-5-5"]) {
  const reply = await fetch(`${gateway}/messages`, { method: "POST", headers, body: JSON.stringify({ model, max_tokens: 20, messages: [{ role: "user", content: "hi" }] }) });
  assert.ok(!reply.ok, `${model} answered ${reply.status}`);
  await reply.text();
}
await poolRequest({ op: "pool-test", provider: "ember" });
assert.equal(ember.hits.length, 0, "no request on the gateway ever reaches Ember");
ember.close();
delete process.env.RYOKU_ACCOUNTS_URL;

// 9. when nobody in the pool can answer, a person with Ember is told where it is, and it is never used unasked
const told = [];
for await (const event of failover({ target, context: { messages: [] }, stream: stream as never, hint: "Choose Ryoku Ember.",
  steps: [{ kind: "direct", provider: "anthropic", model: "claude-sonnet-5-5" }],
  model: (provider, id) => ({ ...(target as object), provider, id }) as never, create: createAssistantMessageEventStream })) told.push(event);
assert.equal(told.length, 1);
assert.equal(told[0].type === "error" && told[0].error.errorMessage, "rate limited Choose Ryoku Ember.");

// 10. OpenCode refuses a request without x-opencode-session (desktop #1248): one name per chat, never the chat's own id
const asked: IncomingMessage["headers"][] = [];
const zen = await fake((_, response) => { asked.push(response.req.headers); sse(response, "ok"); });
setupPool(dir, async () => "sk-test-key");
setPaid([{ id: "opencode-go", name: "OpenCode Go", subscription: false, gateway: zen.url, models: [{ id: "deepseek-v4.1-flash", name: "Flash", context: 128_000 }] }]);
await poolRequest({ op: "pool-set", provider: "opencode-go", on: true, direct: false });
for (const session of ["account_1", "account_1", "account_2", undefined]) {
  const reply = await serve("paid", { model: "paid", stream: true, messages: [] }, new AbortController().signal, ["opencode-go"], session);
  assert.ok(reply.ok);
}
const chats = asked.map(item => item["x-opencode-session"]);
assert.ok(chats.every(Boolean));
assert.equal(chats[0], chats[1]);
assert.equal(new Set(chats).size, 3);
assert.ok(!chats.some(item => String(item).includes("account")));
assert.equal(asked[0]["user-agent"], "Ryoni");
zen.close();

stopPool();
for (const item of [limited, good, broken, picky, empty, small, roomy, last, tooler]) item.close();
console.log("pool: ok");
