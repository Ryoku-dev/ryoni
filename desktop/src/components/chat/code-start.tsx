import { FolderOpenIcon, FolderPlusIcon, GithubLogoIcon, LinkIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import type { EngineCall } from "../../engine-api";
import { displayOmpTitle, type OmpChat } from "../../chat/chat-api";
import type { OmpProjectInfo } from "../../projects/project-api";
import type { OmpWorkspaceStatus } from "../../projects/workspace-api";
import { Button } from "../../ui/button";
import { projectName } from "../projects/project-menu";
import { ago } from "../../lib/relative-time";
import "./chat-kinds.css";

export interface ProjectFacts { rules?: string; branch?: string; changes?: number; notes?: number }

/** Facts only, read from the project: nothing here is a promise about what Ryoni will do. */
export function projectFacts(info: OmpProjectInfo | undefined, status: OmpWorkspaceStatus | undefined, notes: number): ProjectFacts {
  return { rules: info?.rules, branch: status?.git?.branch ?? info?.branch, changes: status?.git ? status.git.changes?.count ?? 0 : undefined, notes };
}

export function CodeStart({ project, facts, recent, open }: { project: string; facts: ProjectFacts; recent: OmpChat[]; open: (chat: OmpChat) => void }) {
  const rows: [string, string][] = [
    ["Rules", facts.rules ? `${facts.rules} will be read` : "No AGENTS.md or CLAUDE.md here"],
    ...(facts.branch ? [["Branch", `${facts.branch}${facts.changes === undefined ? "" : facts.changes ? `, ${facts.changes} uncommitted ${facts.changes === 1 ? "change" : "changes"}` : ", no uncommitted changes"}`] as [string, string]] : []),
    ...(facts.notes ? [["Notes", `${facts.notes} saved project ${facts.notes === 1 ? "note" : "notes"}`] as [string, string]] : []),
  ];
  return <section className="code-start" aria-label={`Start in ${projectName(project)}`}>
    <h2>{projectName(project)}</h2>
    <p className="code-start-path" title={project}>{`\u200e${project}`}</p>
    <dl className="code-start-facts">{rows.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
    {!!recent.length && <div className="code-start-recent">
      <h3>Continue</h3>
      <ul>{recent.map(chat => <li key={chat.id}>
        <button type="button" onClick={() => open(chat)}><span>{displayOmpTitle(chat.title)}</span><time dateTime={new Date(chat.updated).toISOString()}>{ago(chat.updated)}</time></button>
      </li>)}</ul>
    </div>}
  </section>;
}

/** Code starts in a project, as OMP starts in a folder. With none, adding one is the first step. */
export function AddProject({ create, folder, clone, github }: { create: () => void; folder: () => void; clone: () => void; github: () => void }) {
  return <section className="code-start code-start-empty" aria-label="Add a project">
    <h2>Code starts in a project</h2>
    <p className="code-start-about">Pick the folder the work happens in. Ryoni reads its rules and keeps its sessions together.</p>
    <div className="code-start-sources" role="group" aria-label="Add a project from">
      <Button variant="outline" onClick={folder}><FolderOpenIcon />Open a folder</Button>
      <Button variant="outline" onClick={create}><FolderPlusIcon />New project</Button>
      <Button variant="outline" onClick={clone}><LinkIcon />Git URL</Button>
      <Button variant="outline" onClick={github}><GithubLogoIcon />GitHub</Button>
    </div>
  </section>;
}


/** The rules file, and how many project notes are saved. The branch and changes come from the workspace status already polled. */
export function useProjectFacts(call: EngineCall, project?: string) {
  const [info, setInfo] = useState<{ project: string; value?: OmpProjectInfo }>();
  const [notes, setNotes] = useState<{ project: string; count: number }>();
  useEffect(() => {
    if (!project) return;
    let live = true;
    void call({ op: "omp-project-info", cwd: project }).then(reply => { if (live) setInfo({ project, value: reply?.ompProjectInfo }); });
    void call({ op: "shared-memory" }).then(reply => {
      const text = reply?.sharedMemory?.find(row => row.cwd === project)?.text ?? "";
      if (live) setNotes({ project, count: text.split("\n").filter(line => line.trim().startsWith("- ")).length });
    });
    return () => { live = false; };
  }, [call, project]);
  return { info: info?.project === project ? info?.value : undefined, notes: notes && notes.project === project ? notes.count : 0 };
}
