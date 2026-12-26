// The toolbar and file sections follow T3 Code's diff panel, MIT. See licenses/t3code-MIT.txt.
import {
  ArrowClockwiseIcon, ArrowCounterClockwiseIcon, ArrowElbowDownLeftIcon, CaretRightIcon, ChatCenteredTextIcon, ColumnsIcon, FileTextIcon, GitDiffIcon, ListDashesIcon, RowsIcon,
  SparkleIcon, SpinnerGapIcon,
} from "@phosphor-icons/react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { EngineCall } from "../engine-api";
import { parsePatch, splitLines, type PatchLine } from "../lib/patch";
import { useHighlighter } from "../lib/use-highlight";
import type { WorkspaceDiff, WorkspaceDiffFile, WorkspaceDiffScope } from "../workspace-tools-api";
import { Button } from "../ui/button";
import { ChoiceSelect } from "../ui/choice-select";
import { DiffNumbers } from "./projects/workspace-status";

const expandedLines = 2400;
const marks: Record<WorkspaceDiffFile["status"], string> = { modified: "M", added: "A", deleted: "D", renamed: "R", untracked: "U" };
const names: Record<WorkspaceDiffFile["status"], string> = { modified: "Modified", added: "Added", deleted: "Deleted", renamed: "Renamed", untracked: "Not in Git yet" };

function remembered(key: string) { try { return localStorage.getItem(key) === "true"; } catch { return false; } }
function remember(key: string, value: boolean) { try { localStorage.setItem(key, String(value)); } catch { /* Session only. */ } }

const signs = { context: " ", add: "+", remove: "-" };
type Revert = (path?: string, hunk?: number, shown?: string) => void;

const FileDiff = memo(function FileDiff({ file, split, mention, revert }: { file: WorkspaceDiffFile; split: boolean; mention: (text: string) => void; revert?: Revert }) {
  const highlighter = useHighlighter();
  const hunks = useMemo(() => parsePatch(file.patch ?? ""), [file.patch]);
  const html = useMemo(() => {
    const lines = new Map<PatchLine, string>();
    if (!highlighter) return lines;
    const language = highlighter.languageOf(file.path);
    if (!language) return lines;
    // Each side is highlighted as a whole, so strings and comments that span lines keep their colour.
    for (const hunk of hunks) for (const side of ["remove", "add"] as const) {
      const rows = hunk.lines.filter(line => line.kind === side || line.kind === "context");
      if (!rows.length) continue;
      highlighter.highlightLines(rows.map(row => row.text).join("\n"), language).forEach((value, index) => {
        if (side === "add" || rows[index].kind === "remove") lines.set(rows[index], value);
      });
    }
    return lines;
  }, [highlighter, hunks, file.path]);
  const code = (line?: PatchLine) => {
    const value = line && html.get(line);
    return value ? <code dangerouslySetInnerHTML={{ __html: value }} /> : <code>{line?.text}</code>;
  };
  const number = (line: PatchLine | undefined, side: "old" | "new") => line?.[side] === undefined ? <i className="diff-number" />
    : <button type="button" className="diff-number" title="Mention this line in the chat" aria-label={`Mention line ${line[side]} in the chat`}
      onClick={() => mention(`${file.path}:${line[side]}`)}>{line[side]}</button>;
  return <div className="diff-code" data-split={split || undefined}>
    {hunks.map((hunk, index) => <div key={index}>
      {(hunk.skipped > 0 || hunk.header || revert) && <div className="diff-gap"><span>{hunk.skipped > 0 && `${hunk.skipped} unchanged ${hunk.skipped === 1 ? "line" : "lines"}`}</span><span>{hunk.header}</span>
        {/* The change goes as it is drawn here, so the engine can refuse one the file has moved past. */}
        {revert && <button type="button" className="diff-revert" title="Take this change out of the file"
          onClick={() => revert(file.path, index, hunk.lines.map(line => signs[line.kind] + line.text).join("\n"))}>Revert</button>}</div>}
      {split ? splitLines(hunk.lines).map(({ left, right }, row) => <div className="diff-pair" key={row}>
        <div className="diff-line" data-kind={left?.kind ?? "empty"}>{number(left, "old")}{code(left)}</div>
        <div className="diff-line" data-kind={right?.kind ?? "empty"}>{number(right, "new")}{code(right)}</div>
      </div>) : hunk.lines.map((line, row) => <div className="diff-line" data-kind={line.kind} key={row}>
        {number(line, "old")}{number(line, "new")}{code(line)}
      </div>)}
    </div>)}
  </div>;
});

export function DiffPanel({ call, cwd, active, busy, open, mention, review, ask, writer }: {
  call: EngineCall; cwd: string; active: boolean; busy: boolean; open: (path: string) => void; mention: (text: string) => void; review: () => void;
  /** Puts a request in the chat's message box. Git's refusal of a commit or a push goes there. */
  ask: (text: string) => void;
  /** The chat whose model can write a commit message. Left out where the harness has no hidden request for it. */
  writer?: string;
}) {
  const [scope, setScope] = useState<WorkspaceDiffScope>("working");
  const [diff, setDiff] = useState<WorkspaceDiff>();
  const [error, setError] = useState(false);
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const [split, setSplit] = useState(() => remembered("ryoni.diff.split"));
  const [wrap, setWrap] = useState(() => remembered("ryoni.diff.wrap"));
  // The commit form: its message and the files left out of it. Undefined while closed.
  const [commit, setCommit] = useState<{ message: string; skip: Record<string, boolean> }>();
  const [sending, setSending] = useState(false);
  const [writing, setWriting] = useState(false);
  const draft = useRef(0);
  const message = useRef<HTMLInputElement>(null);
  // The field is off while the model writes, which drops the caret. It comes back so Enter commits.
  useEffect(() => { if (!writing) message.current?.focus(); }, [writing]);
  const [done, setDone] = useState("");
  // The last reverted change can be put back until something else is done here.
  const [undo, setUndo] = useState(false);
  const [refused, setRefused] = useState("");
  // The refusal the chat can be asked about: only one from a commit or a push, in Git's own words.
  const [asked, setAsked] = useState<{ text: string; what: "commit" | "push" }>();
  const last = useRef("");
  const load = useCallback(async () => {
    const reply = await call({ op: "workspace-diff", cwd, scope });
    const text = JSON.stringify(reply?.workspaceDiff);
    setError(!reply?.workspaceDiff);
    // An unchanged reply keeps the same objects, so an open diff does not redraw under the reader.
    if (!reply?.workspaceDiff || text === last.current) return;
    last.current = text;
    setDiff(reply.workspaceDiff);
  }, [call, cwd, scope]);
  useEffect(() => {
    if (!active) return;
    const read = () => { if (!document.hidden) void load(); };
    read();
    const timer = window.setInterval(read, busy ? 2500 : 8000);
    window.addEventListener("focus", read);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", read); };
  }, [active, busy, load]);
  const revert = useCallback(async (path?: string, hunk?: number, shown?: string, status?: WorkspaceDiffFile["status"]) => {
    const reply = await call({ op: "workspace-revert", cwd, path, hunk, shown, undo: path === undefined || undefined });
    setRefused(reply?.workspaceRefused ?? "");
    if (!reply?.workspaceReverted) return;
    setDone(path === undefined ? "Put the change back" : status === "deleted" ? `Restored ${path}` : status === "untracked" || status === "added" ? `Removed ${path}`
      : `Reverted ${hunk === undefined ? "the changes" : "a change"} in ${path}`);
    setUndo(path !== undefined);
    await load();
  }, [call, cwd, load]);
  const shown = diff?.scope === scope ? diff : undefined;
  let budget = expandedLines;
  const files = (shown?.files ?? []).map(file => {
    budget -= file.added + file.removed;
    return { file, closed: folded[file.path] ?? budget < 0 };
  });
  const allClosed = !!files.length && files.every(item => item.closed);
  // Change by change for an edited file. A new file is removed and a deleted one restored, whole.
  const whole = (file: WorkspaceDiffFile) => file.status === "untracked" || file.status === "added" ? "Remove this new file"
    : file.status === "deleted" ? "Restore this file" : undefined;
  const canRevert = (file: WorkspaceDiffFile) => scope === "working" && !busy && (file.status === "modified" ? !!file.patch : !!whole(file));
  const chosen = files.filter(({ file }) => !commit?.skip[file.path]).map(item => item.file);
  async function run(request: Parameters<EngineCall>[0]) {
    setSending(true);
    setRefused("");
    // An earlier "Pushed to" under a refusal would read as if it went through.
    setDone("");
    try {
      const reply = await call(request);
      // A refusal (a hook, a rejected push) stays up in Git's own words, and the form stays for another try.
      if (!reply || reply.workspaceRefused) {
        setRefused(reply?.workspaceRefused ?? "");
        setAsked(reply?.workspaceRefused ? { text: reply.workspaceRefused, what: request.op === "workspace-push" ? "push" : "commit" } : undefined);
        return;
      }
      setDone(reply.workspaceCommitted ? `Committed ${reply.workspaceCommitted}` : `Pushed to ${reply.workspacePushed}`);
      setCommit(undefined);
      setUndo(false);
      await load();
    } finally { setSending(false); }
  }
  const paths = () => chosen.flatMap(file => file.previousPath ? [file.path, file.previousPath] : [file.path]);
  async function write() {
    if (!writer) return;
    // A second click stops the wait. ponytail: the engine's call runs to its end, and its answer is dropped.
    if (writing) { draft.current++; setWriting(false); return; }
    const mine = ++draft.current;
    setWriting(true);
    setRefused("");
    try {
      const reply = await call({ op: "workspace-commit-message", cwd, paths: paths(), chatId: writer });
      if (mine !== draft.current) return;
      if (reply?.workspaceMessage) setCommit(form => form && { ...form, message: reply.workspaceMessage! });
      else setRefused(reply?.workspaceRefused ?? "Could not write a message.");
    } finally { if (mine === draft.current) setWriting(false); }
  }
  return <section className="diff-panel" aria-label="Changes">
    <div className="panel-toolbar">
      <ChoiceSelect compact aria-label="Changes to show" value={scope} onValueChange={value => setScope(value as WorkspaceDiffScope)}>
        <option value="working">Uncommitted</option>
        <option value="branch">{shown?.base ? `Since ${shown.base}` : "This branch"}</option>
      </ChoiceSelect>
      {!!shown?.files.length && <><span className="panel-count">{shown.files.length} {shown.files.length === 1 ? "file" : "files"}</span><DiffNumbers {...shown} /></>}
      <span className="panel-space" />
      {scope === "working" && !!files.length && <Button size="xs" variant={commit ? "secondary" : "outline"} aria-expanded={!!commit} disabled={busy || sending}
        title={busy ? "Wait for the agent to finish" : "Commit these changes"} onClick={() => { setDone(""); setRefused(""); setCommit(commit ? undefined : { message: "", skip: {} }); }}>Commit</Button>}
      {scope === "working" && !!shown?.unpushed && <Button size="xs" variant="outline" disabled={sending} title="Push this branch. Never forces."
        onClick={() => void run({ op: "workspace-push", cwd })}>Push {shown.unpushed}</Button>}
      {!!files.length && <>
        <Button size="icon-xs" variant="ghost-muted" aria-label="Ask for a review of these changes" title="Ask for a review" onClick={review}><ChatCenteredTextIcon /></Button>
        <Button size="icon-xs" variant="ghost-muted" aria-label={allClosed ? "Expand all files" : "Collapse all files"} title={allClosed ? "Expand all" : "Collapse all"}
          onClick={() => setFolded(Object.fromEntries(files.map(({ file }) => [file.path, !allClosed])))}><ListDashesIcon /></Button>
        <Button size="icon-xs" variant={wrap ? "secondary" : "ghost-muted"} aria-pressed={wrap} aria-label="Wrap long lines" title="Wrap long lines"
          onClick={() => { remember("ryoni.diff.wrap", !wrap); setWrap(!wrap); }}><ArrowElbowDownLeftIcon /></Button>
        <Button size="icon-xs" variant="ghost-muted" aria-label={split ? "Show changes in one column" : "Show changes side by side"} title={split ? "One column" : "Side by side"}
          onClick={() => { remember("ryoni.diff.split", !split); setSplit(!split); }}>{split ? <RowsIcon /> : <ColumnsIcon />}</Button>
      </>}
      <Button size="icon-xs" variant="ghost-muted" aria-label="Refresh changes" title="Refresh" onClick={() => void load()}><ArrowClockwiseIcon /></Button>
    </div>
    {commit && <form className="diff-commit" onSubmit={event => {
      event.preventDefault();
      void run({ op: "workspace-commit", cwd, message: commit.message, paths: paths() });
    }}>
      <input ref={message} autoFocus aria-label="Commit message" placeholder={writing ? "Writing a message…" : "Commit message"} maxLength={4000} value={commit.message} disabled={writing}
        onChange={event => setCommit({ ...commit, message: event.target.value })} onKeyDown={event => { if (event.key === "Escape") setCommit(undefined); }} />
      {writer && <Button type="button" size="icon-xs" variant="ghost-muted" aria-label={writing ? "Stop writing the message" : "Write the message from these changes"}
        title={writing ? "Stop writing the message" : "Write the message from these changes"} disabled={!writing && (!chosen.length || sending || busy)} onClick={() => void write()}>{writing ? <SpinnerGapIcon className="animate-spin" /> : <SparkleIcon />}</Button>}
      <Button type="submit" size="xs" disabled={!commit.message.trim() || !chosen.length || sending || busy || writing}>
        {sending ? "Committing…" : `Commit ${chosen.length} ${chosen.length === 1 ? "file" : "files"}`}</Button>
    </form>}
    {refused && <p className="diff-note diff-done diff-refused" role="alert">{refused}
      {asked?.text === refused && <button type="button" className="diff-revert" title="Put this in the message box"
        onClick={() => ask(`Git refused the ${asked.what}:\n\n${refused.trim()}\n\nFix what it names and say when it is ready. Do not force anything.`)}>Ask the chat</button>}</p>}
    {done && <p className="diff-note diff-done" role="status">{done}{undo && <button type="button" className="diff-revert" onClick={() => revert()}>Undo</button>}</p>}
    <div className="panel-scroll" data-wrap={wrap || undefined}>
      {!files.length && <div className="panel-empty"><GitDiffIcon size={22} />
        {error ? "Could not read the changes." : !shown ? "Reading changes…" : !shown.repository ? "This folder is not a Git repository."
          : scope === "branch" ? shown.base ? `No changes since ${shown.base}.` : "No main branch to compare with." : "No uncommitted changes."}</div>}
      {files.map(({ file, closed }) => {
        const cut = file.path.lastIndexOf("/") + 1;
        return <article className="diff-file" key={file.path}>
          <header>
            {commit && <input type="checkbox" aria-label={`Include ${file.path} in the commit`} checked={!commit.skip[file.path]}
              onChange={event => setCommit({ ...commit, skip: { ...commit.skip, [file.path]: !event.target.checked } })} />}
            <button type="button" aria-expanded={!closed} onClick={() => setFolded({ ...folded, [file.path]: !closed })} title={file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}>
              <CaretRightIcon size={12} /><b data-status={file.status} title={names[file.status]}>{marks[file.status]}</b>
              <span className="diff-path"><small>{file.path.slice(0, cut)}</small><span>{file.path.slice(cut)}</span></span>
            </button>
            {file.binary ? <small>Binary</small> : <DiffNumbers {...file} />}
            {canRevert(file) && <Button size="icon-micro" variant="ghost-muted" aria-label={whole(file) ? `${whole(file)}: ${file.path}` : `Revert all changes in ${file.path}`}
              title={whole(file) ?? "Revert this file"} onClick={() => revert(file.path, undefined, undefined, file.status)}><ArrowCounterClockwiseIcon /></Button>}
            {file.status !== "deleted" && <Button size="icon-micro" variant="ghost-muted" aria-label={`Open ${file.path}`} title="Open file" onClick={() => open(file.path)}><FileTextIcon /></Button>}
          </header>
          {!closed && (file.patch ? <FileDiff file={file} split={split} mention={mention} revert={file.status === "modified" && canRevert(file) ? revert : undefined} />
            : <p className="diff-note">{file.truncated ? "This diff is too large to show here." : file.binary ? "Binary file." : file.previousPath ? `Renamed from ${file.previousPath}.` : "No text changes."}</p>)}
        </article>;
      })}
      {!!shown?.more && <p className="diff-note">{shown.more.toLocaleString()} more files are not shown.</p>}
    </div>
  </section>;
}
