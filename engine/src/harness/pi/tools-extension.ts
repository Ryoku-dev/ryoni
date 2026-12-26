/** Runs inside Pi and little-coder. Adds Ryoni's tools, and asks before commands and edits when the chat says to. */
export const toolsExtension = `// Written by Ryoni. Changes are lost.
const url = process.env.RYONI_TOOLS_URL, token = process.env.RYONI_TOOLS_TOKEN, access = process.env.RYONI_ACCESS;
delete process.env.RYONI_TOOLS_TOKEN;
let next = 0;
async function call(method, params, signal) {
  const response = await fetch(url, { method: "POST", signal, headers: { "content-type": "application/json", authorization: "Bearer " + token },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++next, method, params }) });
  if (!response.ok) throw new Error("Ryoni's tools are not available.");
  const body = await response.text();
  const line = body.startsWith("{") ? body : body.split("\\n").find(row => row.startsWith("data: "))?.slice(6);
  const message = JSON.parse(line);
  if (message.error) throw new Error(message.error.message);
  return message.result;
}
const quiet = new Set(["read", "grep", "find", "ls", "glob", "todo"]);
export default async function (pi) {
  const { tools } = await call("tools/list", {});
  for (const tool of tools) pi.registerTool({
    name: tool.name, label: tool.title ?? tool.name, description: tool.description, parameters: tool.inputSchema, promptSnippet: tool.title ?? tool.name,
    async execute(_id, params, signal) {
      const result = await call("tools/call", { name: tool.name, arguments: params }, signal);
      if (result.isError) throw new Error(result.content.map(block => block.text ?? "").join("\\n"));
      return { content: result.content, details: {} };
    },
  });
  // little-coder brings tools of its own, which a bot without file access does not get.
  if (process.env.RYONI_ONLY) pi.on("before_agent_start", () => { pi.setActiveTools(tools.map(tool => tool.name)); });
  // An app's job holds the app's tools and nothing else, or Pi ends before it asks a model.
  const only = JSON.parse(process.env.RYONI_EXACT || "null");
  if (only) pi.on("before_agent_start", () => {
    const held = pi.getActiveTools();
    if (held.length !== only.length || !only.every(name => held.includes(name))) process.exit(3);
  });
  if (access !== "ask") return;
  const allowed = new Set();
  pi.on("tool_call", async (event, ctx) => {
    if (quiet.has(event.toolName) || allowed.has(event.toolName)) return;
    const about = event.input.command ?? event.input.path ?? JSON.stringify(event.input);
    const answer = await ctx.ui.select("Allow tool: " + event.toolName + "\\n" + String(about).slice(0, 4000), ["Approve Once", "Approve for This Chat", "Deny"]);
    if (answer === "Approve for This Chat") allowed.add(event.toolName);
    if (answer !== "Approve Once" && answer !== "Approve for This Chat") return { block: true, reason: "The user declined this." };
  });
}
`;
