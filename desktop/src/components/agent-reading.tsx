import { useState } from "react";
import type { OmpActivity } from "../chat/transcript-api";
import { readAddress } from "../lib/agent-reading";
import { PageCard } from "./chat/page-card";

const host = (address?: string) => (address && URL.canParse(address) ? new URL(address).hostname : "");

// With no title, the domain alone would repeat for every page on one site, so the path goes with it.
function label(row: OmpActivity) {
  const address = readAddress(row);
  const path = address && URL.canParse(address) ? new URL(address).pathname.replace(/\/$/, "") : "";
  return row.page?.title || (host(address) && `${host(address)}${path}`) || "A page";
}

function Shown({ row }: { row: OmpActivity }) {
  const address = readAddress(row), site = host(address);
  if (row.state === "error") return <p className="visual-reading-line" role="alert">{row.error || `Ryoni could not read ${site || "that page"}.`}</p>;
  if (row.state === "running" || !address && !row.page) return <p className="visual-reading-line" role="status">
    Reading {site || "a page"}…</p>;
  // A browse step carries no read of its own, so the card is built from the address it opened.
  const page = row.page ?? { url: address!, title: site, site };
  return <ul className="omp-activity-list"><PageCard row={{ ...row, page }} /></ul>;
}

/** What the agent read this turn, newest in front. Quick reads never open the live browser, so they show here. */
export function AgentReading({ reads }: { reads: readonly OmpActivity[] }) {
  const [picked, setPicked] = useState<{ id: string; count: number }>();
  // A newer read takes the panel back unless the owner is stepping through older ones.
  const shown = (picked?.count === reads.length && reads.find(row => row.id === picked.id)) || reads[reads.length - 1];
  return <div className="visual-reading">
    <small className="visual-reading-by">Read by the agent</small>
    <Shown row={shown} />
    {reads.length > 1 && <ol className="visual-reading-list" aria-label="Pages the agent read">
      {reads.map(row => <li key={row.id}>
        <button type="button" aria-current={row === shown || undefined} onClick={() => setPicked({ id: row.id, count: reads.length })}>{label(row)}</button>
      </li>)}
    </ol>}
  </div>;
}
