import { useEffect, useMemo, useState } from "react";
import { initialWorkspace, loadLegacyWorkspace } from "./fixtures";
import type { EngineRequest, EngineResponse } from "./engine-api";
import type { StartNotice } from "./bot-automation-api";
import type { ConversationApproval } from "./conversation-tools-api";
import type { Workspace } from "./model";
import { shareWorkspace } from "./workspace-reuse";
import type { TaskLive } from "./task-flow-api";

type Edit = (workspace: Workspace) => Workspace;

export function useWorkspace() {
  const [legacy] = useState(() => window.ryoni?.currentEnvironment() ? undefined : loadLegacyWorkspace());
  const [initial] = useState(() => legacy ?? initialWorkspace());
  const [workspace, showWorkspace] = useState(initial);
  const [active, setActive] = useState<string[]>([]);
  const [engineChatAlerts, setEngineChatAlerts] = useState(false);
  const [error, setError] = useState("");
  const [conversationApprovals, setConversationApprovals] = useState<ConversationApproval[]>([]);
  const [startNotice, setStartNotice] = useState<StartNotice>();
  const [botLearned, setBotLearned] = useState<EngineResponse["botLearned"]>();
  const [live, setLive] = useState<Record<string, TaskLive>>({});
  const backend = useMemo(() => {
    let confirmed: EngineResponse | undefined;
    let connecting: Promise<EngineResponse> | undefined;
    let writes = Promise.resolve();
    let refreshing = false, again = false;
    const pending: Edit[] = [];

    function render() {
      showWorkspace(pending.reduce((value, edit) => edit(value), confirmed?.workspace ?? initial));
      if (confirmed) {
        setActive(confirmed.active);
        setEngineChatAlerts(confirmed.engineChatAlerts === true);
      }
    }

    async function request(action: EngineRequest) {
      if (!window.ryoni) throw new Error("Open Ryoni from its desktop launcher to connect the local service.");
      return window.ryoni.engine(action);
    }

    function receive(response: EngineResponse) {
      // The window holds a copy of the workspace in the props of every view that has not re-rendered
      // since it arrived. Sharing everything that did not change keeps those copies from each
      // carrying a copy of every bot, thread and message.
      if (confirmed?.workspace && response.workspace) response.workspace = shareWorkspace(confirmed.workspace, response.workspace);
      if (!confirmed || response.revision >= confirmed.revision) confirmed = response;
      setConversationApprovals(response.conversationApprovals ?? []);
      setStartNotice(response.startNotice);
      setBotLearned(response.botLearned);
      render();
      if (Date.now() >= keep) setError("");
      return response;
    }

    function connect() {
      if (confirmed) return Promise.resolve(confirmed);
      // A fresh window has nothing to import. The service may already be running a bot with its own model.
      return connecting ??= request(legacy ? { op: "init", workspace: legacy } : { op: "get" })
        .then(receive).finally(() => { connecting = undefined; });
    }

    // Something in the window reads the engine every second or so. Without this a failed action's
    // reason was wiped before it could be read, and the action looked like it had done nothing.
    let keep = 0;
    function report(cause: unknown, action = false) {
      if (action) keep = Date.now() + 6000;
      setError(cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': Error: /, "") : "Ryoni is unavailable.");
    }

    function queue<T>(job: () => Promise<T>) {
      const saved = writes.then(job);
      writes = saved.then(() => undefined, () => undefined);
      return saved;
    }

    return {
      refresh: async () => {
        // One full fetch at a time: stacked refreshes each carried a fresh copy of the whole workspace
        // into the renderer, and the older copies stayed behind.
        if (refreshing) { again = true; return; }
        refreshing = true;
        try { if (confirmed) receive(await request({ op: "get" })); else await connect(); }
        catch (cause) { report(cause); }
        finally {
          refreshing = false;
          if (again) { again = false; void backend.refresh(); }
        }
      },
      edit: (edit: Edit) => {
        pending.push(edit);
        render();
        void queue(async () => {
          try {
            let base = await connect();
            for (let attempt = 0; attempt < 6; attempt++) {
              if (confirmed && confirmed.revision >= base.revision) base = confirmed;
              const value = edit(base.workspace);
              if (value === base.workspace) return;
              const next = await request({ op: "update", revision: base.revision, workspace: value });
              if (!confirmed || next.revision >= confirmed.revision) confirmed = next;
              if (!next.conflict) { if (Date.now() >= keep) setError(""); return; }
              base = next;
            }
            throw new Error("The workspace changed while this edit was saving. Try again.");
          } catch (cause) { report(cause); }
          finally { pending.splice(pending.indexOf(edit), 1); render(); }
        });
      },
      call: (action: EngineRequest) => {
        if (action.op === "mention-search" || action.op === "ryoku-agent-reference" || action.op === "bot-model-preview" || action.op === "bot-files" || action.op.startsWith("bot-file-") || action.op === "bot-effective-prompt" || action.op === "bot-timer" || action.op === "bot-apps-list" || action.op === "bot-apps-tools" || action.op.startsWith("usage-") || action.op.startsWith("harness") || action.op.startsWith("local") || action.op.startsWith("shared-memory") || action.op.startsWith("prowl-") || action.op.startsWith("forge-") || action.op.startsWith("terminal-") || action.op.startsWith("workspace-") || action.op.startsWith("shown-") || (action.op.startsWith("omp-") && action.op !== "omp-project-add" && action.op !== "omp-project-remove" && action.op !== "omp-chat-organize" && action.op !== "omp-chat-delete" && action.op !== "omp-chat-restore" && action.op !== "omp-chat-draft" && action.op !== "omp-chat-access" && action.op !== "omp-chat-new" && action.op !== "omp-chat-goal")) {
          return request(action).catch(cause => { report(cause, true); return undefined; });
        }
        return queue(async () => {
        try { await connect(); return receive(await request(action)); }
        catch (cause) { report(cause, true); return undefined; }
        });
      },
    };
  }, [initial, legacy]);

  useEffect(() => {
    void backend.refresh();
    let open = true, unwatch: (() => void) | undefined, retry = 0, pulseTimer = 0;
    let seen = "";
    // The engine pushes every change. The slow check covers a stream that dropped, or an older engine on another machine.
    const listen = () => {
      unwatch = window.ryoni?.watchWorkspace(pulse => {
        if (!open) return;
        if (!pulse) { unwatch?.(); unwatch = undefined; seen = ""; retry = window.setTimeout(listen, 3000); return; }
        setLive(pulse.live);
        const now = [pulse.revision, pulse.approvals, ...pulse.active].join();
        // A burst of pulses is one refresh: each refresh brings a fresh copy of the whole workspace.
        if (now !== seen) { seen = now; window.clearTimeout(pulseTimer); pulseTimer = window.setTimeout(() => void backend.refresh(), 250); }
      });
    };
    listen();
    // A fallback for a stream that dropped without saying so, or an older engine on another machine.
    const timer = window.setInterval(() => void backend.refresh(), 300000);
    return () => { open = false; unwatch?.(); window.clearTimeout(retry); window.clearTimeout(pulseTimer); window.clearInterval(timer); };
  }, [backend]);

  return { workspace, live, active, error, engineChatAlerts, conversationApprovals, startNotice, botLearned, setWorkspace: backend.edit, call: backend.call };
}
