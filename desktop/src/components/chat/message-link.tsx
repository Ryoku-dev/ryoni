import { FileCodeIcon } from "@phosphor-icons/react";
import { createContext, useContext, type ReactNode } from "react";
import { parseRyoniChatLink } from "../../chat-links-api";
import { chatBrowserUrl, projectCitation, type OmpSource } from "../../chat/transcript-api";
import { isTurnPage } from "../../lib/answer-sources";
import { ShownContext } from "../shown-media";
import { CopyControl, Formula } from "./message-code";
import { ryokuChipReason, ryokuPages, ryokuSettingsLabel, ryokuSettingsLink, ryokuTargetLink } from "../../integrations/ryoku/ryoku-native-api";
import { useRyokuHost, useRyokuLive } from "../../integrations/ryoku/use-ryoku-native";
import { foundPath } from "../../lib/found-path";
import { announce } from "../../lib/notice";
import { Button } from "../../ui/button";
import { useState } from "react";
import type { RyokuPage } from "../../integrations/ryoku/ryoku-native-api";

export function RyokuSettingsButton({ page, label }: { page: RyokuPage; label?: undefined } | { page: string; label: string }) {
  const host = useRyokuHost();
  const reason = ryokuChipReason(page as RyokuPage, useRyokuLive());
  const [state, setState] = useState<"idle" | "opening">("idle");
  const name = label ? label.replace(/^Open /, "") : ryokuPages[page as RyokuPage];
  // A desktop this machine does not run used to drop the button out of the answer in silence.
  if (!window.ryoni || !host.status) return null;
  if (!host.status.shell) return <span className="answer-action-note" role="note">{name} is a Ryoku desktop page, and this device is not running Ryoku.</span>;
  return <>
    <Button type="button" size="xs" variant="outline" className="answer-action" disabled={state === "opening"} aria-disabled={reason ? true : undefined} onClick={() => {
      // Left pressable on purpose: a dead button says nothing, and the toast says why.
      if (reason) return announce(reason);
      setState("opening");
      void window.ryoni!.engine({ op: "ryoku-settings", page }).then(
        () => setState("idle"), () => {
          // The sentence belongs in the toast: inside the paragraph it split the answer's own words.
          setState("idle");
          announce(`Ryoku did not open ${name}. Check that the desktop is running, then try again.`);
        });
    }}>{state === "opening" ? `Opening ${name}…` : label ?? ryokuSettingsLabel(page as RyokuPage)}</Button>
  </>;
}

/** The pages this turn read or searched, so a link in an answer can say whether they were checked. */
export const TurnPagesContext = createContext<readonly OmpSource[] | undefined>(undefined);

export function SourceLink({ url, title, children, describedBy, unopened }: { url: string; title?: string; children: ReactNode; describedBy?: string;
  /** The reply links a page this turn never read. Only its tooltip says so, never its words. */ unopened?: boolean }) {
  const browse = useContext(ShownContext)?.browse;
  const host = new URL(url).hostname;
  const label = title ? `Copy source link for ${title}` : `Copy link ${host}`;
  const className = title ? "omp-source-button" : "omp-inline-source";
  // A bare address has no spaces to wrap at, so it may break after each slash and, failing that, anywhere.
  const shown = typeof children === "string" && /^https?:\/\//iu.test(children) ? children.split(/(?<=[^/]\/)(?!\/)/u).flatMap((part, at) => at ? [<wbr key={at} />, part] : [part]) : children;
  const bare = shown !== children || undefined;
  const tip = `${browse ? "Open in this chat’s browser" : "Open in your browser"} · ${url}`
    + (unopened ? " · Ryoni has not opened this page in this turn" : "");
  return <>
    <button type="button" className={className} data-url={bare} aria-label={`Open ${title ?? (typeof children === "string" ? children : "link")} in browser at ${host}`}
      aria-describedby={describedBy} title={tip}
      onClick={() => { if (browse) browse(url); else void window.ryoni?.openDocumentLink(url); }}>
      {shown}
    </button>
    <CopyControl value={url} label={label} className={title ? "message-copy" : "inline-link-copy"} />
  </>;
}

/** A file name in inline code opens in the project viewer; other code stays plain. */
export function InlineCode({ className, children }: { className?: string; children?: ReactNode }) {
  const project = useContext(ShownContext)?.project;
  const named = !className && typeof children === "string" && /\.[A-Za-z][A-Za-z0-9]{1,11}$/.test(children) ? foundPath(children) : undefined;
  const file = named && project ? projectCitation(named, project.cwd) : undefined;
  return file ? <button type="button" className="omp-inline-source" title={`Open ${file.path}`} onClick={() => project!.open(file.path)}><code>{children}</code></button>
    : className?.includes("math-inline") && typeof children === "string" ? <Formula text={children} />
    : <code className={className}>{children}</code>;
}

export function MessageLink({ href, children }: { href?: string; children?: ReactNode }) {
  const project = useContext(ShownContext)?.project;
  const pages = useContext(TurnPagesContext);
  const page = ryokuSettingsLink(href);
  if (page) return <RyokuSettingsButton page={page} />;
  const target = ryokuTargetLink(href);
  if (target) return <RyokuSettingsButton page={target} label={String(children)} />;
  const thread = href && parseRyoniChatLink(href);
  if (thread) return <button type="button" className="omp-inline-source" onClick={() => window.dispatchEvent(new CustomEvent("ryoni:open-thread", { detail: thread }))}>{children}</button>;
  const url = chatBrowserUrl(href);
  // The address as the model wrote it decides: the browser link drops its query, and a page the turn
  // searched often carries one.
  if (url) return <SourceLink url={url} unopened={pages && href ? !isTurnPage(href, pages) : undefined}>{children}</SourceLink>;
  const file = project && projectCitation(href, project.cwd);
  return file ? <button type="button" className="omp-inline-source" title={`Open ${file.path}${file.line ? ` at line ${file.line}` : ""}`}
    onClick={() => project.open(file.path, file.line)}><FileCodeIcon size={13} />{children}</button> : <>{children}</>;
}
