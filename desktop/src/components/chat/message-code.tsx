import { ArrowElbowDownLeftIcon, ArrowsOutSimpleIcon, CheckIcon, CopyIcon, DownloadSimpleIcon, EyeIcon, LinkSimpleIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useHighlighter } from "../../lib/use-highlight";
import { Overlay } from "../../ui/overlay";
import { ReadingContext } from "../chat-reading";
import { codeFileName, foundPath } from "../../lib/found-path";
import { FileResultActions } from "./file-result-actions";
import { ShownContext, ShownView } from "../shown-media";
import type { ShownMedia } from "../../shown-media-api";
import { useTypeset } from "../../lib/use-typeset";

/** A formula as it is written on paper. Until the typesetter loads, and for one it cannot read, the source stands. */
export function Formula({ text, display }: { text: string; display?: boolean }) {
  const typeset = useTypeset();
  const html = useMemo(() => typeset?.formulaHtml(text.trim(), !!display), [typeset, text, display]);
  const Tag = display ? "div" : "span";
  return html ? <Tag className="omp-formula" data-display={display || undefined} dangerouslySetInnerHTML={{ __html: html }} />
    : <code className="omp-formula-source">{text}</code>;
}

/** A Mermaid code block, drawn. Text that is not a diagram yet, as in a reply still being written, stays code. */
function useDiagram(text: string, wanted: boolean) {
  const typeset = useTypeset();
  const [drawn, setDrawn] = useState<string>();
  useEffect(() => {
    if (!typeset || !wanted) return;
    let current = true;
    // The last drawing that worked stays up while newer text is still arriving.
    const timer = window.setTimeout(() => void typeset.diagramSvg(text).then(svg => { if (current) setDrawn(svg); }, () => undefined), 200);
    return () => { current = false; window.clearTimeout(timer); };
  }, [typeset, text, wanted]);
  return drawn;
}

/** Code that is a page or a drawing can be looked at, in the same closed frame a shown page gets. */
const drawable = (language: string | undefined, source: string) =>
  /^(html?|svg)$/i.test(language ?? "") ? /^\s*</.test(source) : /^xml$/i.test(language ?? "") && /^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(source);

export function CopyControl({ value, children, className, label, link, describedBy }: { value: string | (() => string); link?: boolean; children?: ReactNode;
  className: string; label: string; describedBy?: string }) {
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(""), 1800);
    return () => window.clearTimeout(timer);
  }, [feedback]);
  async function copy() {
    try {
      if (await window.ryoni?.copyText(typeof value === "function" ? value() : value)) { setFeedback("Copied"); return; }
    } catch { /* The desktop clipboard may be unavailable. */ }
    setFeedback("Could not copy");
  }
  const Icon = !feedback ? (link ? LinkSimpleIcon : CopyIcon) : feedback === "Copied" ? CheckIcon : WarningCircleIcon;
  return <button type="button" className={className} onClick={() => void copy()} title={feedback || label} aria-label={label} aria-describedby={describedBy}>
    {children}<Icon size={14} aria-hidden="true" />
    {feedback && <span className="sr-only" role="status">{feedback}</span>}
  </button>;
}

export function MessageCode({ text, language }: { text: string; language?: string }) {
  const { wrapCode } = useContext(ReadingContext);
  const [wrap, setWrap] = useState<boolean>();
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(false);
  const wrapped = wrap ?? !!wrapCode;
  const highlighter = useHighlighter();
  const source = text.replace(/\n$/, "");
  const html = useMemo(() => {
    const known = language && highlighter?.languageOf(language);
    return known ? highlighter!.highlightLines(source, known).join("\n") : undefined;
  }, [highlighter, language, source]);
  const lines = useMemo(() => (source.match(/\n/g)?.length ?? 0) + 1, [source]);
  const large = lines > 8 || source.length > 180;
  const call = useContext(ShownContext)?.call;
  const diagram = /^mermaid$/i.test(language ?? "");
  const canPreview = diagram || !!call && drawable(language, source);
  const [chosen, setPreview] = useState<boolean>();
  const drawing = useDiagram(source, diagram && chosen !== false);
  // A diagram opens drawn once it can be. A page waits to be asked.
  const preview = chosen ?? (diagram && !!drawing);
  const [page, setPage] = useState<ShownMedia | null>();
  useEffect(() => {
    if (!preview || !call || diagram) return;
    let current = true;
    // A reply still being written changes its code, so the page waits for it to hold still.
    const timer = window.setTimeout(() => void call({ op: "shown-code", html: source, title: `${language} preview` })
      .then(reply => { if (current) setPage(reply?.shown ?? null); }), 250);
    return () => { current = false; window.clearTimeout(timer); };
  }, [call, language, preview, source]);
  const block = (expanded: boolean) => <div className="omp-code-block" data-wrap={wrapped || undefined} data-expanded={expanded || undefined} data-preview={preview && !expanded || undefined}>
    <div className="omp-code-header">
      <span>{language || "Code"}{lines > 8 && <small> · {lines.toLocaleString()} lines</small>}</span>
      {canPreview && !expanded && <button type="button" className="omp-code-preview" title={preview ? "Show the code" : "Preview what this code draws"} aria-pressed={preview} onClick={() => setPreview(!preview)}>
        <EyeIcon size={15} />{diagram ? "Diagram" : "Preview"}
      </button>}
      {large && !expanded && <button type="button" title="Expand code" aria-label="Expand code" onClick={() => setOpen(true)}>
        <ArrowsOutSimpleIcon size={15} />
      </button>}
      {large && <button type="button" title={saved ? "Saved" : "Save as a file"} aria-label="Save code as a file" onClick={() => void window.ryoni?.saveText(codeFileName(language), text)
        .then(done => { if (!done) return; setSaved(true); window.setTimeout(() => setSaved(false), 1800); }, () => undefined)}>
        {saved ? <CheckIcon size={15} /> : <DownloadSimpleIcon size={15} />}
      </button>}
      <button type="button" title="Wrap lines" aria-label="Wrap lines" aria-pressed={wrapped} onClick={() => setWrap(!wrapped)}>
        <ArrowElbowDownLeftIcon size={15} />
      </button>
      <CopyControl value={text} label="Copy code" className="omp-code-copy">Copy</CopyControl>
    </div>
    {preview && !expanded ? <div className="omp-code-page">{diagram
      ? drawing ? <div className="omp-diagram" role="img" aria-label="Diagram" dangerouslySetInnerHTML={{ __html: drawing }} /> : <p role="status">Ryoni cannot draw this diagram.</p>
      : page ? <ShownView media={page} />
      : <p role="status">{page === null ? "This code cannot be previewed." : "Drawing the preview…"}</p>}</div>
      : <pre tabIndex={large ? 0 : undefined}>{html ? <code dangerouslySetInnerHTML={{ __html: html }} /> : <code>{source}</code>}</pre>}
  </div>;
  const found = foundPath(source);
  return <>
    {block(false)}
    {found && <FileResultActions path={found} />}
    {open && <Overlay open title="Code viewer" close={() => setOpen(false)}>{block(true)}</Overlay>}
  </>;
}
