import { FolderOpenIcon as FolderOpen } from "@phosphor-icons/react";
import { useState, type FormEvent } from "react";
import type { EngineCall } from "../../engine-api";
import type { OmpClone } from "../../projects/project-api";
import { Button } from "../../ui/button";
import { Overlay } from "../../ui/overlay";
import "./projects.css";

export type OmpProjectSetupMode = "clone" | "create" | "github";

function gitName(input: string) {
  return input.trim().split(/[/:]/).filter(Boolean).at(-1)?.replace(/\.git$/i, "").replace(/^[^a-z0-9]+/i, "") ?? "";
}

function gitHubUrl(input: string) {
  const slug = input.trim().replace(/\.git$/i, "");
  const match = /^([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)\/([a-z0-9._-]{1,100})$/i.exec(slug);
  if (!match || match[2] === "." || match[2] === "..") return;
  return `https://github.com/${match[1]}/${match[2]}.git`;
}

export function OmpProjectSetup({ call, complete, close, mode }: {
  call: EngineCall;
  complete: (path: string) => Promise<boolean>;
  close: () => void;
  mode: OmpProjectSetupMode;
}) {
  const [remote, setRemote] = useState("");
  const [folder, setFolder] = useState("");
  const [name, setName] = useState<string>();
  const [job, setJob] = useState<OmpClone>();
  const [checkout, setCheckout] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const cloning = mode !== "create";
  const github = mode === "github";
  const directory = name ?? gitName(remote);
  const title = github ? "Clone GitHub repository" : cloning ? "Clone repository" : "New project";
  const action = checkout ? "Add project" : cloning ? "Clone repository" : "Create project";

  async function chooseFolder() {
    const selected = await window.ryoni?.selectOmpDirectory();
    if (selected) setFolder(selected);
  }

  async function register(path: string) {
    setCheckout(path);
    if (await complete(path)) close();
    else setError("The project folder is ready. Try adding it again.");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !directory) return;
    setError("");
    if (!folder) { setError("Choose a parent folder first."); return; }
    const source = github ? gitHubUrl(remote) ?? "" : remote.trim();
    if (!checkout && cloning && !source) {
      setError(github ? "Enter the GitHub repository as owner/repo." : "Enter a Git repository URL.");
      return;
    }
    setBusy(true);
    try {
      if (checkout) return await register(checkout);
      if (!cloning) {
        const result = await call({ op: "omp-project-create", folder, name: directory });
        if (result?.ompCreatedProject) await register(result.ompCreatedProject);
        else setError("Could not create the project. Check the destination and folder name.");
        return;
      }
      let state = (await call({ op: "omp-project-clone", repository: source, folder, name: directory }))?.ompClone;
      if (!state) { setError("Could not start the clone. Check the repository and destination."); return; }
      const id = state.id;
      setJob(state);
      while (state.state === "cloning") {
        await new Promise(resolve => window.setTimeout(resolve, 550));
        const result = await call({ op: "omp-project-clone-status", id });
        if (!result?.ompClone) { setError("Could not read the clone status."); return; }
        state = result.ompClone;
        setJob(state);
      }
      if (state.state === "complete" && state.path) await register(state.path);
      else if (state.state === "failed") setError(state.message || "Could not clone the repository.");
    } finally { setBusy(false); }
  }

  const nameInput = <label>{cloning ? "Folder name" : "Project name"}<input required value={directory}
    readOnly={busy || !!checkout} maxLength={120} pattern="[a-zA-Z0-9][a-zA-Z0-9._ \-]*" spellCheck={false}
    onChange={event => setName(event.target.value)} placeholder={cloning ? "repository" : "my-project"} autoFocus={!cloning} /></label>;
  return <Overlay open title={title} close={() => { if (!busy) close(); }}>
    <form className="omp-project-setup" onSubmit={submit}>
      {cloning ? <label>{github ? "GitHub repository" : "Repository URL"}<input required value={remote}
        placeholder={github ? "owner/repo" : "https://github.com/owner/repository.git"} readOnly={busy || !!checkout}
        onChange={event => setRemote(event.target.value)} autoFocus spellCheck={false} /></label> : nameInput}
      <div className="omp-project-destination" role="group" aria-label="Parent folder">
        <span>Parent folder</span>
        <div className="omp-project-destination-path"><span title={folder}>{folder || "Choose a folder"}</span>
          <Button type="button" size="xs" variant="outline" aria-label="Browse destination" disabled={busy || !!checkout}
            onClick={() => void chooseFolder()}><FolderOpen /> Browse</Button></div>
      </div>
      {cloning && nameInput}
      {error && <p className="omp-project-setup-error" role="alert">{error}</p>}
      <div className="omp-project-setup-actions">
        {busy && <span role="status">{checkout ? "Adding project…" : cloning ? "Cloning…" : "Creating…"}</span>}
        {!busy && job?.state === "cancelled" && <span role="status">Clone cancelled</span>}
        {busy && cloning && !checkout ? <Button type="button" size="sm" variant="outline" disabled={!job || job.state !== "cloning"}
          onClick={() => { if (job) void call({ op: "omp-project-clone-cancel", id: job.id }); }}>Cancel clone</Button>
          : <>
            <Button type="button" size="sm" variant="ghost-muted" disabled={busy} onClick={close}>Cancel</Button>
            <Button type="submit" size="sm" disabled={busy || !directory || (cloning && !remote.trim())}>{action}</Button>
          </>}
      </div>
    </form>
  </Overlay>;
}
