// The harness's own server is not the project's: its port must not show in the ports chip.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { ompWorkspaceStatus } from "./src/projects/workspace-status";

test("a listener that is the harness server itself is dropped, the agent's children stay", { timeout: 20000 }, async t => {
  const child = spawn(process.execPath, ["-e", "require('net').createServer().listen(0,'127.0.0.1',function(){console.log(this.address().port)})"], { stdio: ["ignore", "pipe", "ignore"] });
  t.after(() => child.kill());
  const port = await new Promise<number>(resolve => child.stdout.once("data", data => resolve(Number(data.toString().trim()))));
  const cwd = process.cwd();
  const asChild = await ompWorkspaceStatus(cwd, true, process.pid);
  assert.ok(asChild.ports.some(row => row.port === port), "a process the agent started is listed");
  const asServer = await ompWorkspaceStatus(cwd, true, process.pid, child.pid);
  assert.ok(!asServer.ports.some(row => row.port === port), "the server's own port is not");
});
