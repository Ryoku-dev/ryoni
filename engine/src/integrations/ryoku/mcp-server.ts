import { record, string } from "../../harness/adapter";
import { jsonProcess, pendingReplies } from "../../harness/process";

/** Said by both sides at the start: "~" in a path stands for the account, and the app alone says which place that is. */
const places = "ryoku/places";

// A Ryoku app answers MCP over stdio, one call at a time. Every Oni Helper reply starts one,
// so it is spoken here rather than through the SDK's client, which a packaged Ryoni would unpack first.
export async function mcpServer(name: string, [command, ...args]: string[], env: NodeJS.ProcessEnv, signal: AbortSignal) {
  signal.throwIfAborted();
  const replies = pendingReplies(name);
  let over = false;
  const child = jsonProcess(command, args, { cwd: process.cwd(), env, name, signal }, message => {
    if (message.method === undefined) replies.settle(message.id, record(message.result), message.error ? string(record(message.error).message) ?? "" : undefined);
  }, reason => { over = true; replies.fail(reason ?? `${name} closed.`); });
  const request = (method: string, params: unknown, timeout = 10_000) => {
    const id = replies.id(), answer = replies.wait(id, timeout);
    child.send({ jsonrpc: "2.0", id, method, params });
    return answer;
  };
  try {
    const hello = await request("initialize", { protocolVersion: "2025-06-18", capabilities: { experimental: { [places]: {} } }, clientInfo: { name: "ryoni", version: "1.0.0" } });
    child.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    return { request, instructions: string(hello.instructions) ?? "", places: places in record(record(hello.capabilities).experimental), close: child.close, get over() { return over; } };
  } catch (error) {
    await child.close();
    throw error;
  }
}
