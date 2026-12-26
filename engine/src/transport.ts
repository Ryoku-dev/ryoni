import { request } from "node:http";
import { pipeline } from "node:stream/promises";
import type { EngineRequest, EngineResponse } from "../../desktop/src/engine-api";
import { socketPath } from "./paths";

export function streamOmpChat(id: string, bot = false) {
  return stream(`/${bot ? "bot" : "omp"}-live/${id}`);
}

export function streamVisualBrowser(scope: string) {
  return stream(`/visual-live/${scope}`);
}

export function streamComputer() {
  return stream("/computer-live");
}

export function streamMachine(name: string) {
  return stream(`/machine-live/${name}`);
}

export function streamTerminal(id: string) {
  return stream(`/terminal-live/${id}`);
}

export function streamRyokuLook() {
  return stream("/ryoku-look-live");
}

export function streamWorkspace() {
  return stream("/workspace-live");
}

function stream(path: string) {
  return new Promise<void>((resolve, reject) => {
    const client = request({ socketPath, path }, response => {
      if (response.statusCode !== 200) { response.resume(); reject(new Error("The live stream is unavailable.")); return; }
      void pipeline(response, process.stdout).then(resolve, reject);
    });
    client.on("error", reject);
    client.end();
  });
}

export function engineRequest(body: EngineRequest): Promise<EngineResponse> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const timeout = body.op === "harness-install" ? 320_000 : body.op === "computer-task" ? 240_000 : body.op === "harnesses" || body.op === "omp-model-picker" || body.op === "vision-check" ? 60_000 : body.op === "forge-worktree" ? 125_000 : body.op === "workspace-commit" || body.op === "workspace-commit-message" || body.op === "workspace-push" ? 135_000 : body.op === "omp-skill-registry-action" ? 52_000
      : body.op === "omp-skill-search" || body.op === "omp-send" || body.op === "omp-chat-model" || body.op === "prowl-overview" || body.op.startsWith("vision-") || body.op.startsWith("forge-") ? 26_000 : 12_000;
    const client = request({ socketPath, method: "POST", path: "/rpc", timeout,
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(data) } }, response => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", chunk => { text += chunk; });
      response.on("error", reject);
      response.on("end", () => {
        try {
          const value = JSON.parse(text);
          if (response.statusCode !== 200) reject(new Error(value.error || "Ryoni could not complete the request."));
          else resolve(value as EngineResponse);
        } catch (error) { reject(error); }
      });
    });
    client.on("timeout", () => client.destroy(new Error("Ryoni did not respond.")));
    client.on("error", reject);
    client.end(data);
  });
}
