import { GlobeHemisphereWestIcon as Globe2, StarIcon as Star } from "@phosphor-icons/react";
import { useId } from "react";
import { pageDated, readWhen } from "../../lib/relative-time";
import { SourceLink } from "./message-link";
import { hostOf, money, sourceLetter, SourceMark, useLocalPicture } from "./transcript";
import type { OmpActivity, OmpPick } from "../../chat/transcript-api";
import "./picks.css";

/** Use the set's image references to keep the row heights steady, even if a cached picture fails. */
function PickCard({ pick, well, modelNote }: { pick: OmpPick; well: boolean; modelNote?: string }) {
  const id = useId();
  const shot = useLocalPicture(pick.image);
  const showSite = !pick.image || shot.failed;
  const cost = money(pick);
  const remembered = cost !== undefined && pick.priceSource === "model";
  // A price the model remembered names no store, so the card does not guess a retailer for it.
  const host = pick.url && !remembered ? hostOf(pick.url) : "";
  const badge = pick.badge && <b className="omp-pick-badge">{pick.badge}</b>;
  const checked = !remembered && pick.priceSource ? `Listed on ${pick.priceSource}` : "";
  const dated = pageDated(pick.pageDate);
  const since = pick.article ? `From the article, no price${dated ? `, updated ${dated}` : ""}` : dated ? `Page updated ${dated}` : readWhen(pick.readAt);
  const listed = [checked, since].filter(Boolean).join(" · ");
  const describedBy = [`${id}-facts`, remembered && modelNote, listed && `${id}-listed`, `${id}-why`].filter(Boolean).join(" ");
  const site = host && <><SourceMark image={pick.favicon} letter={sourceLetter(host)} /><small>{host}</small></>;
  const body = <>
    {well
      ? <span className="omp-pick-shot">
        {shot.source ? <img src={shot.source} alt="" decoding="async" />
          : showSite && site ? <span className="omp-pick-site">{site}</span> : <Globe2 size={20} aria-hidden="true" />}
        {badge}
      </span>
      : (site || badge) && <span className="omp-pick-top">{site}{badge}</span>}
    <span className="omp-pick-text">
      <span className="omp-pick-name">{pick.name}</span>
      <span className="omp-pick-facts" id={`${id}-facts`}>
        {cost ? <strong className={remembered ? "omp-pick-guess" : undefined}>{remembered ? `about ${cost}` : cost}</strong>
          : pick.product && !pick.article && <span className="omp-pick-note">Price not listed</span>}
        {remembered && !modelNote && <span className="omp-pick-note">not checked</span>}
        {pick.rating !== undefined && <span className="omp-pick-rating"><Star size={11} aria-hidden="true" />{pick.rating.toFixed(1)}</span>}
      </span>
      {listed && <small className="omp-pick-listed" id={`${id}-listed`}>{listed}</small>}
      <span className="omp-pick-why" id={`${id}-why`}>{pick.why}</span>
      {!!host && well && !showSite && <small>{host}</small>}
    </span>
  </>;
  return <li className={well ? "omp-pick" : "omp-pick omp-pick-compact"}>
    {pick.url ? <SourceLink url={pick.url} title={pick.name} describedBy={describedBy}>{body}</SourceLink>
      : <div className="omp-source-button">{body}</div>}
  </li>;
}

export function PickCards({ row }: { row: OmpActivity }) {
  const noteId = useId();
  const picks = row.picks ?? [];
  if (!picks.length) return null;
  const title = row.summary ?? "Picks";
  const well = picks.some(pick => pick.image);
  const priced = picks.filter(pick => pick.price !== undefined);
  const modelNote = priced.length && priced.every(pick => pick.priceSource === "model") ? noteId : undefined;
  return <li className="omp-activity-item omp-picks-item">
    <div className="omp-picks">
      <div className="omp-picks-head">
        <strong title={title}>{title}</strong>
        <small>{picks.length} {picks.length === 1 ? "option" : "options"}</small>
      </div>
      <ul className="omp-picks-grid" aria-label={title}>
        {picks.map((pick, index) => <PickCard key={`${pick.url ?? pick.name}:${index}`} pick={pick} well={well} modelNote={modelNote} />)}
      </ul>
      {modelNote && <p className="omp-picks-price-note" id={modelNote}>Prices from the model, not checked on the store</p>}
    </div>
  </li>;
}
