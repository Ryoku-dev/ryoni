// The harness's own server is not the project's: its port must not show in the ports chip.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { ompWorkspaceStatus } from "./src/projects/workspace-status";

test("the harness server's own port is dropped, even behind a launcher, and the agent's children stay", { timeout: 20000 }, async t => {
  // Like the opencode-ai 1.x npm launcher: the pid Ryoni spawned is not the pid that listens.
  const server = "require('net').createServer().listen(0,'127.0.0.1',function(){console.log(this.address().port,process.pid)})";
  const launcher = spawn(process.execPath, ["-e", `require('child_process').spawn(process.execPath,['-e',${JSON.stringify(server)}],{stdio:'inherit'})`], { stdio: ["ignore", "pipe", "ignore"] });
  const other = spawn(process.execPath, ["-e", server], { stdio: ["ignore", "pipe", "ignore"] });
  const listening = (child: typeof other) => new Promise<number[]>(resolve => child.stdout.once("data", data => resolve(data.toString().trim().split(" ").map(Number))));
  const [[port, listener], [project]] = await Promise.all([listening(launcher), listening(other)]);
  t.after(() => { process.kill(listener); launcher.kill(); other.kill(); });
  const cwd = process.cwd();
  const asChild = await ompWorkspaceStatus(cwd, true, process.pid);
  assert.ok(asChild.ports.some(row => row.port === port), "a process the agent started is listed");
  const asServer = await ompWorkspaceStatus(cwd, true, process.pid, port);
  assert.ok(!asServer.ports.some(row => row.port === port), "the server's own port is not");
  assert.ok(asServer.ports.some(row => row.port === project), "the agent's other listeners stay");
});
