import type { ProjectTool } from "./agent-vault-api";

export interface SecretField { name: string; label: string; placeholder?: string; secret: boolean }

export interface ConversationApproval {
  id: string;
  vault?: boolean;
  projectTool?: ProjectTool & { method: string; endpoint: string; header: string; arguments?: string };
  action: "vault" | "team" | "configure" | "read" | "create" | "rename" | "draft" | "send" | "settle" | "snooze" | "wake" | "schedule" | "hire" | "assign" | "answer" | "tool" | "connector-access" | "ryoport" | "ryoport-view" | "ryoku-desktop" | "doctor" | "settings" | "show" | "secret" | "remember";
  directOnly?: boolean;
  origin: { id: string; title: string; kind: "project" | "bot"; fullAccess?: boolean };
  target: string;
  detail?: string;
  /** The word on the button that allows it, when the app that asks has its own. */
  yes?: string;
  ryoportCommand?: string;
  /** What to ask for. The values themselves only travel in `secret-answer`, and the agent never gets an `unseen` one. */
  secret?: { url?: string; fields: SecretField[]; unseen?: boolean };
}

export type ConversationToolsRequest =
  | { op: "conversation-approval"; approvalId: string; allow: boolean; note?: string }
  | { op: "secret-answer"; approvalId: string; values: Record<string, string> }
  | { op: "omp-chat-draft"; chatId: string; text: string };

export interface ConversationToolsReply {
  conversationApprovals?: ConversationApproval[];
}
