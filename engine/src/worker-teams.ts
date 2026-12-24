import { controllerBotId, replaceById, takesTasks, type Workspace } from "../../desktop/src/model";
import { cleanupOptions, defaultCleanupMinutes, goalStage, goalTasks, teamInUse, type TeamMember, type TeamPost, type TeamRequest, type WorkerTeam } from "../../desktop/src/team-api";
import { cleanupDelay, deleteTeam, getTeam, keepTeam } from "./team-lifecycle";
import { approveConversationAction } from "./conversation-approvals";
import type { ConversationApproval } from "../../desktop/src/conversation-tools-api";
import type { HostTool } from "./chat/host-tools";
import type { openStore } from "./store";
import { OmpError } from "./harness/omp/client";

export type TeamStore = Awaited<ReturnType<typeof openStore>>;
export const clean = (value: unknown, length: number) => typeof value === "string" ? value.trim().slice(0, length) : "";
export function teamPost(kind: TeamPost["kind"], text: string, botId?: string, goalId?: string, taskId?: string): TeamPost {
  return { id: crypto.randomUUID(), at: Date.now(), kind, text, botId, goalId, taskId };
}

type TeamSave = Extract<TeamRequest, { op: "team-save" }>;
export function saveTeam(ws: Workspace, input: TeamSave, managerTurn?: string) {
  const prior = input.id ? getTeam(ws, input.id) : undefined;
  const editingHere = managerTurn && prior?.current?.id === managerTurn && prior.current.botId === controllerBotId && prior.current.kind === "chat";
  if (prior && (prior.current || prior.replies.length) && !editingHere) throw new OmpError("Wait for this team’s replies before editing it.");
  const name = clean(input.name, 70);
  if (!name || ws.teams?.some(t => t.id !== prior?.id && t.name.toLowerCase() === name.toLowerCase())) throw new OmpError("Choose a unique team name.");
  const members = input.members;
  if (!Array.isArray(members) || members.length < 2 || members.length > 24 || members.some(m => !m || typeof m.research !== "boolean"
      || m.botId === controllerBotId || !ws.bots.some(bot => bot.id === m.botId)) || new Set(members.map(m => m.botId)).size !== members.length) {
    throw new OmpError("Choose 2 to 24 different workers. Controller already manages every team.");
  }
  const cleanupMinutes = cleanupDelay(input.cleanupMinutes ?? (prior ? prior.cleanupMinutes ?? 0 : defaultCleanupMinutes));
  const last = prior && ws.goals?.find(g => g.teamId === prior.id || g.researchTeamId === prior.id);
  let deleteAt = prior?.deleteAt;
  if (!cleanupMinutes) deleteAt = undefined;
  else if (prior && cleanupMinutes !== prior.cleanupMinutes && last?.status === "done" && !teamInUse(ws, prior.id)) {
    deleteAt = Date.now() + cleanupMinutes * 60000;
  }
  const team: WorkerTeam = { id: prior?.id ?? crypto.randomUUID(), name, members: members.map(({ botId, research }) => ({ botId, research })),
    cleanupMinutes, deleteAt, current: prior?.current, replies: prior?.replies ?? [], posts: prior?.posts ?? [] };
  return { workspace: { ...ws, teams: replaceById(ws.teams ?? [], team) }, result: { teamId: team.id } };
}

export function queueTeamChat(ws: Workspace, input: Extract<TeamRequest, { op: "team-send" }>) {
  const team = ws.teams?.find(t => t.id === input.teamId);
  const text = clean(input.text, 8000);
  if (!team || !text) throw new OmpError("Choose a team and enter a message.");
  if (team.replies.length) throw new OmpError("Wait for the team to finish replying.");
  const ids = team.members.map(m => m.botId);
  if (input.to && !ids.includes(input.to) && input.to !== controllerBotId) throw new OmpError("Choose someone on this team.");
  const replies = input.to ? [input.to] : ids;
  const post = teamPost("owner", text);
  const deleteAt = team.deleteAt && team.cleanupMinutes ? Date.now() + team.cleanupMinutes * 60000 : undefined;
  const updated = { ...team, deleteAt, posts: [...team.posts, post], replies };
  return { workspace: { ...ws, teams: replaceById(ws.teams ?? [], updated) }, result: { teamId: team.id } };
}

export function teamTool(store: TeamStore, origin: ConversationApproval["origin"]): HostTool {
  return {
    name: "ryoni_teams", label: "Manage worker teams", loadMode: "essential",
    description: "Manage real worker teams. List before editing. Create with a name and 2–24 existing worker IDs. Edit only the fields requested, supplying the entire new membership if it changes. Use researchIds for researchers. cleanupMinutes deletes the team after its final goal completes (default 15 for new teams, 0 keeps it). Keep cancels cleanup. Delete removes a free team and its room, retaining workers and goal history. Use Goals for deadlines and budgets.",
    parameters: { type: "object", additionalProperties: false, required: ["action"], properties: {
      action: { type: "string", enum: ["list", "create", "edit", "keep", "delete"] }, teamId: { type: "string" }, name: { type: "string" },
      cleanupMinutes: { type: "integer", enum: cleanupOptions },
      workerIds: { type: "array", items: { type: "string" } }, researchIds: { type: "array", items: { type: "string" } },
    } },
    run: async (input, signal) => {
      const ws = store.read().workspace;
      if (input.action === "list") return JSON.stringify({
        workers: ws.bots.filter(takesTasks).map(({id, name, jobTitle}) => ({id, name, jobTitle})),
        teams: ws.teams?.map(({ id, name, members, cleanupMinutes, deleteAt }) => ({ id, name, members, cleanupMinutes: cleanupMinutes ?? 0,
          deleteAt: deleteAt && new Date(deleteAt).toISOString(), openGoals: teamInUse(ws, id) })) ?? [],
        goals: ws.goals?.map(goal => {
          const { id, title, status, teamId, dueAt, usage, reason, tokens, turns, dollars, reserve } = goal;
          const tasks = goalTasks(ws, id);
          const next = tasks.find(t => t.status !== "done" && t.status !== "canceled");
          return { id, title, status, teamId, researchTeamId: goal.researchTeamId, dueAt, usage, reason, limits: { tokens, turns, dollars, reserve },
            stage: goalStage(goal, tasks), total: tasks.length, accepted: tasks.filter(t => t.status === "done").length,
            next: next && { owner: next.botId, title: next.title, startsAt: next.assignment?.startsAt, feedback: next.assignment?.feedback?.slice(0, 500) } };
        }) ?? [],
      });
      const action = input.action;
      if (action !== "create" && action !== "edit" && action !== "delete" && action !== "keep") throw new OmpError("Choose a team action.");
      const prior = action === "create" ? undefined : getTeam(ws, clean(input.teamId, 90));
      let detail: string;
      let target: string;
      let apply: (workspace: Workspace) => { workspace: Workspace; result: { teamId: string } };
      if (action === "delete" || action === "keep") {
        const id = prior!.id;
        target = prior!.name;
        detail = action === "keep" ? "Cancel automatic team deletion." : "Delete this team and close its shared chat. Workers and goal history stay.";
        apply = state => action === "keep" ? keepTeam(state, id) : deleteTeam(state, id, origin.id);
      } else {
        if (input.workerIds !== undefined && !Array.isArray(input.workerIds) || input.researchIds !== undefined && !Array.isArray(input.researchIds)) {
          throw new OmpError("Provide worker and researcher IDs as lists.");
        }
        const ids = Array.isArray(input.workerIds) ? input.workerIds : prior?.members.map(m => m.botId) ?? [];
        const researchers = Array.isArray(input.researchIds) ? input.researchIds : undefined;
        if (researchers?.some(id => !ids.includes(id))) throw new OmpError("Each researcher must be on this team.");
        const members: TeamMember[] = ids.map(botId => ({ botId,
          research: researchers?.includes(botId) ?? prior?.members.some(m => m.botId === botId && m.research) ?? false }));
        const name = clean(input.name ?? prior?.name, 70);
        const cleanupMinutes = cleanupDelay(input.cleanupMinutes === undefined
          ? prior ? prior.cleanupMinutes ?? 0 : defaultCleanupMinutes : input.cleanupMinutes as number);
        const request: TeamSave = { op: "team-save", id: prior?.id, name, members, cleanupMinutes };
        apply = state => saveTeam(state, request, origin.id);
        target = name;
        detail = (prior ? "Update" : "Create") + " team with " +
          members.map(m => (ws.bots.find(bot => bot.id === m.botId)?.name ?? "") + (m.research ? " (research)" : "")).join(", ") +
          ". Members share this chat. " + (cleanupMinutes ? "Delete " + cleanupMinutes + " minutes after the last goal." : "Keep after completion.");
      }
      apply(ws);
      await approveConversationAction({ origin, action: "team", target, detail }, signal);
      const result = await store.write(({ workspace }) => {
        signal.throwIfAborted();
        if (prior && getTeam(workspace, prior.id) !== prior) throw new OmpError("The team changed. Check the current roster and try again.");
        return apply(workspace);
      });
      const team = store.read().workspace.teams?.find(t => t.id === result.teamId);
      return JSON.stringify({ ...result, action, name: target, cleanupMinutes: team?.cleanupMinutes, deleteAt: team?.deleteAt });
    },
  };
}
