import { BrainIcon, FolderOpenIcon, GlobeIcon, KeyIcon, ShieldCheckIcon as ShieldCheck, TerminalWindowIcon } from "@phosphor-icons/react";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { ConversationApproval } from "../conversation-tools-api";
import type { EngineCall } from "../engine-api";
import { announce } from "../lib/notice";
import { justTyped, mayAnswer } from "../lib/typing-guard";
import { Button } from "../ui/button";
import { SecretCard } from "./secret-card";
import { ToolRequest, toolRequest, ApprovalFacts, UNDO_COMMAND } from "./tool-request";
import "./conversation-approval.css";

const actions: Record<ConversationApproval["action"], string> = {
  team: "Change this worker team", configure: "Update this worker", read: "Read this conversation", create: "Create a conversation", rename: "Rename this conversation",
  draft: "Save a draft in this conversation", send: "Send a message to this conversation",
  settle: "Settle this conversation", snooze: "Snooze this conversation", wake: "Wake this conversation",
  schedule: "Change this bot’s automation", hire: "Create this worker", assign: "Assign this task", answer: "Send this answer to the bot?", tool: "Allow this action?",
  vault: "Use a saved credential?",
  "connector-access": "Change connector access",
  ryoport: "Approve a Ryoport action?",
  "ryoport-view": "Open the guest view?",
  "ryoku-desktop": "Approve a desktop action?",
  doctor: "Repair this?", settings: "Change this in Settings?",
  remember: "Save this note to bot memory?", show: "Show this file?", secret: "A secret is needed",
};

/** A tool ask reads the same in a chat card and in the Inbox: both take their words from here. */
export function toolAsk(approval: ConversationApproval) {
  const line = approval.detail?.indexOf("\n") ?? -1;
  return approval.action === "tool" && line > 0 ? toolRequest(approval.detail!.slice(0, line), approval.detail!.slice(line + 1)) : undefined;
}

export const approvalTitle = (approval: ConversationApproval) => toolAsk(approval)?.title ?? (approval.ryoportCommand ? "Review RyoSSH command" : approval.projectTool ? "Run this project tool?"
  : approval.action === "remember" ? `Save to ${approval.target}’s memory?` : approval.action === "doctor" ? `Repair ${approval.target}?` : actions[approval.action]);

/** True for a click made after the question on screen has been there long enough to read. */
export function useSettled(question: string) {
  const shown = useRef({ at: Infinity, typing: false });
  useEffect(() => { shown.current = { at: Date.now(), typing: justTyped() }; }, [question]);
  return (event: { detail: number }) => mayAnswer(shown.current, event);
}

const NoteDrafts = createContext<Map<string, string> | undefined>(undefined);

/** Preserve the edit between Inbox and the bot chat, only while this request is pending. */
export function PendingNotes({ approvals, children }: { approvals: ConversationApproval[]; children: ReactNode }) {
  const [drafts] = useState(() => new Map<string, string>());
  useEffect(() => {
    for (const id of drafts.keys()) if (!approvals.some(row => row.id === id)) drafts.delete(id);
  }, [approvals, drafts]);
  return <NoteDrafts value={drafts}>{children}</NoteDrafts>;
}

type NoticeProps = { approval: ConversationApproval; count: number; inline?: boolean; call: EngineCall; onApproved: (approval: ConversationApproval) => void };

export function ConversationApprovalNotice(props: NoticeProps) {
  return props.approval.secret ? <SecretCard {...props} placement={props.inline ? "chat" : "inbox"} /> : <ApprovalNotice {...props} />;
}

function ApprovalNotice({ approval, count, inline, call, onApproved }: NoticeProps) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const memory = approval.action === "remember";
  const drafts = useContext(NoteDrafts);
  const [note, setNote] = useState(() => drafts?.get(approval.id) ?? approval.detail ?? "");
  const settled = useSettled(approval.id);
  async function decide(allow: boolean, event: { detail: number }) {
    if (!settled(event)) return;
    setPending(true);
    const reply = await call({ op: "conversation-approval", approvalId: approval.id, allow, ...(memory && allow && { note }) });
    if (reply?.botFileError) setError(reply.botFileError);
    else if (!reply) setError("Could not save this decision. Try again.");
    else if (allow) onApproved(approval);
    else announce("Denied");
    setPending(false);
  }

  const tool = approval.projectTool;
  const detail = approval.detail ?? "";
  const request = toolAsk(approval);
  return <section className="conversation-approval" data-tool={!!tool || !!approval.ryoportCommand || undefined} data-inline={inline || undefined} aria-label="Conversation approval">
    <header>{memory ? <BrainIcon size={16} /> : <ShieldCheck size={15} />}<strong>{approvalTitle(approval)}</strong>{count > 1 && <small>{count} pending</small>}</header>
    <div className="conversation-approval-body">
      {!inline && <><p><strong>{approval.target}</strong></p>
      <small>Requested by {approval.origin.title}</small></>}
      {memory ? <>
        <textarea className="memory-suggestion" aria-label="Proposed memory note" maxLength={600} value={note} rows={2}
          readOnly={pending} onChange={event => { setError(""); setNote(event.target.value); drafts?.set(approval.id, event.target.value); }} />
        <small>Edit before saving. {approval.target}’s model will receive this note {approval.directOnly ? "only in your direct chats." : "in chats and tasks."} Leave out secrets.</small>
      </> : approval.ryoportCommand ? <>
        {inline && <strong>{approval.target}</strong>}
        <p>{approval.detail}</p>
        <div className="approval-tool"><span><TerminalWindowIcon /><code dir="ltr">{approval.ryoportCommand}</code></span></div>
        <ApprovalFacts touch="a terminal on the host above, with your saved keys" undo={UNDO_COMMAND} />
      </> : tool ? <>
        <div className="approval-tool">
          <span><FolderOpenIcon /><code>{tool.directory}</code></span>
          <span><TerminalWindowIcon /><code>{tool.command}</code></span>
          <span><GlobeIcon /><code>{tool.method} {tool.endpoint}</code></span>
          <span><KeyIcon /><code>{tool.variable} → {tool.header}</code></span>
          {tool.mcpTool && <code>{tool.mcpTool} {tool.arguments || "{}"}</code>}
        </div>
        <small>Runs with your file permissions on {window.ryoni?.currentEnvironment() ? "the SSH host" : "this machine"}. Only allow trusted code.</small>
        <ApprovalFacts touch="that endpoint, with the saved credential above" undo="No. Ryoni cannot undo a call to another service." />
      </> : request ? <ToolRequest request={request} raw={detail} /> : approval.detail ? <>
        {/* A chat card left out what the request points at, which is the one thing a stranger needs. */}
        {inline && <p><strong>{approval.target}</strong></p>}
        <div className="conversation-approval-detail">{approval.detail}</div>
        {approval.action === "ryoku-desktop" && <ApprovalFacts touch="your Ryoku desktop" undo="Mostly, by setting it back in Ryoku. Not by Ryoni itself." />}
      </> : null}
      {error && <p role="alert">{error}</p>}
    </div>
    <footer><Button type="button" size="compact" variant="ghost-muted" disabled={pending} onClick={event => void decide(false, event)}>{memory ? "Skip" : approval.action === "settings" ? "No" : "Deny"}</Button>
      <Button type="button" size="compact" disabled={pending || memory && !note.trim()} onClick={event => void decide(true, event)}>{memory ? "Save note" : approval.yes ?? (approval.action.startsWith("ryoport") || approval.action === "ryoku-desktop" ? "Approve once" : "Allow once")}</Button></footer>
  </section>;
}
