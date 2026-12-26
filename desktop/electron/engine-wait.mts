/** How long the window waits for the engine to answer one request, in milliseconds. */
export function engineWait(op: string, action?: unknown) {
  // Shortening a chat is one long model call, and the engine answers when it is done.
  if (op === "omp-chat-action" && action === "compact") return 300_000;
  // The engine gives npm five minutes to install another agent.
  if (op === "harness-install") return 330_000;
  if (op === "forge-worktree") return 130_000;
  // A commit hook or a push may run two minutes, and a model may take 90 seconds to write the message.
  if (op === "workspace-commit" || op === "workspace-commit-message" || op === "workspace-push") return 140_000;
  // The first check may stand behind the desktop's own question about sharing the screen.
  if (op === "omp-skill-registry-action" || op === "vision-check") return 60_000;
  return op === "omp-skill-search" || op === "omp-send" || op === "omp-cancel" || op === "omp-chat-queue" || op === "prowl-overview" || op.startsWith("vision-") || op.startsWith("forge-") || op.startsWith("local") ? 34_000 : 22_000;
}
