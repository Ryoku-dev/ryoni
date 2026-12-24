import { CaretDownIcon, MagnifyingGlassIcon } from "@phosphor-icons/react";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { bytes, discrete, fitWords, gpuRoom, memory, quality, ramRoom, tokens, type Fit, type LocalHit, type LocalMachine, type LocalPick, type LocalReply, type LocalRepo, type LocalRequest, type LocalStatus, type StrataRow } from "../harness/local-api";
import { Button } from "../ui/button";
import { SettingsSkeleton } from "../ui/skeleton";

export type LocalAsk = (request: LocalRequest) => Promise<LocalReply | undefined>;
export const part = (value: number) => ({ "--part": `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%` }) as CSSProperties;

/** Two bars on every model: how much of the free graphics memory it takes, and how much of the free system memory. */
export function FitMark({ row, machine }: { row: Fit; machine: LocalMachine }) {
  const chip = discrete(machine).every(gpu => gpu.shared), onCard = chip ? row.need : row.need * row.onGpu;
  return <span className="local-fit" data-place={row.place} data-tight={row.tight || undefined} aria-hidden="true">
    {(!chip || !machine.gpus.length) && <i style={part(onCard / (gpuRoom(machine) || Infinity))} title={`${memory(onCard)} of graphics memory`} />}
    <i style={part((chip ? row.need : row.need - onCard) / (ramRoom(machine) || Infinity))} title={`${memory(chip ? row.need : row.need - onCard)} of system memory`} />
  </span>;
}


const count = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const traits = (row: LocalHit) => [row.params && `${count.format(row.params)} parameters`, row.moe && "mixture of experts", row.tools ? "tools" : "chat only", row.thinking && "thinks", row.vision && "pictures"];
const placeWords = { gpu: "Fits your graphics card", split: "Shares with system memory", ram: "Runs on the processor", none: "Probably too big" } as const;

/** One button for a size: what it does depends on what is already here. */
function Get({ local, ask, repo, quant, size, here, name }: { local: LocalStatus; ask: LocalAsk; repo: string; quant: string; size: number; here?: boolean; name: string }) {
  const job = local.jobs.find(row => row.id === `${repo}:${quant}`), room = local.machine.disk.free > size + 1e9;
  if (here || local.models.some(row => row.repo === repo && row.quant === quant)) return <Button size="sm" variant="ghost-muted" disabled>On this computer</Button>;
  return <Button size="sm" variant="outline" disabled={!!job && job.state !== "failed" || !room} aria-label={`Download ${name} ${quant}`}
    onClick={() => void ask({ op: "local-download", repo, quant })}>{job && job.state !== "failed" ? job.state === "paused" ? "Paused" : "Downloading…" : room ? "Download" : "Disk is full"}</Button>;
}

/** Sizes around the suggested one. A publisher offers twenty and more, and most answer no question. */
function Sizes({ repo, local, ask }: { repo: string; local: LocalStatus; ask: LocalAsk }) {
  const [detail, setDetail] = useState<LocalRepo>();
  const [failed, setFailed] = useState(false);
  const [all, setAll] = useState(false);
  useEffect(() => { let open = true; void ask({ op: "local-repo", repo }).then(reply => { if (open) { setDetail(reply?.localRepo); setFailed(!reply?.localRepo); } }); return () => { open = false; }; }, [ask, repo]);
  if (failed) return <div className="local-sizes"><p className="local-note">The sizes did not load. Close this row and open it again.</p></div>;
  if (!detail) return <div className="local-sizes"><p className="local-note" role="status">Reading the sizes…</p></div>;
  const { machine } = local, best = detail.quants.findIndex(row => row.recommended), at = best < 0 ? 2 : best;
  const rows = all ? detail.quants : detail.quants.slice(Math.max(0, at - 2), at + 3);
  return <div className="local-sizes">
    {detail.gated && !local.settings.hasToken && <p className="local-note">The publisher asks you to accept terms on huggingface.co first. Then save a token under Engine and settings.</p>}
    {best < 0 && <p className="local-note">{detail.quants.length ? "No size of this model runs well on this computer." : "This page has no GGUF file Ryoni can run."}</p>}
    <ul>{rows.map(row => <li key={row.name} data-place={row.fit.place}><div className="local-row">
      <span className="local-copy"><strong>{row.name}{row.recommended && <span className="local-best">Best here</span>}</strong>
        <small>{[quality(row.bits), fitWords(row.fit, machine, detail.moe), row.fit.place !== "none" ? `${tokens(row.fit.context)} conversation` : `needs ${memory(row.fit.need)}`].filter(Boolean).join(" · ")}</small></span>
      <FitMark row={row.fit} machine={machine} />
      <span className="local-size">{bytes(row.size)}</span>
      <span className="local-actions"><Get local={local} ask={ask} repo={repo} quant={row.name} size={row.size} here={row.here} name={detail.name} /></span>
    </div></li>)}</ul>
    <div className="local-more">
      {rows.length < detail.quants.length && <Button size="sm" variant="ghost-muted" onClick={() => setAll(true)}>All {detail.quants.length} sizes</Button>}
      <Button size="sm" variant="ghost-muted" onClick={() => void window.ryoni?.openDocumentLink(`https://huggingface.co/${repo}`)}>Read about it on Hugging Face</Button>
      {detail.license && <span className="local-note" style={{ alignSelf: "center" }}>Licence: {detail.license}</span>}
    </div>
  </div>;
}

let kept: LocalPick[] | undefined;
function Picks({ local, ask }: { local: LocalStatus; ask: LocalAsk }) {
  const [picks, setPicks] = useState(kept);
  const [failed, setFailed] = useState(false);
  useEffect(() => { void ask({ op: "local-picks" }).then(reply => { if (reply?.localPicks) setPicks(kept = reply.localPicks); else setFailed(!kept); }); }, [ask]);
  if (failed) return <p className="local-note">Suggestions need a connection to huggingface.co.</p>;
  if (!picks) return <SettingsSkeleton />;
  if (!picks.length) return <p className="local-note">None of the current models fits the memory free now. Close some apps, or search for a smaller one.</p>;
  return <ul className="local-list" aria-label="Suggested for this computer">{picks.map(row => <li key={row.repo}><div className="local-row">
    <span className="local-copy"><strong>{row.name} <span>{row.quant} · {bytes(row.size)}</span></strong><small>{row.why}</small><small>{[...traits(row), `${tokens(row.fit.context)} conversation`].filter(Boolean).join(" · ")}</small></span>
    <FitMark row={row.fit} machine={local.machine} />
    <span className="local-actions"><Get local={local} ask={ask} repo={row.repo} quant={row.quant} size={row.size} name={row.name} /></span>
  </div></li>)}</ul>;
}

function Hit({ row, local, ask, open, toggle }: { row: LocalHit; local: LocalStatus; ask: LocalAsk; open: boolean; toggle: () => void }) {
  return <li className="local-hit"><button type="button" className="local-row" aria-expanded={open} onClick={toggle}>
    <span className="local-copy"><strong>{row.name} <span>{row.author}</span></strong><small>{[...traits(row), `${count.format(row.downloads)} downloads`, row.place && placeWords[row.place]].filter(Boolean).join(" · ")}</small></span>
    <CaretDownIcon aria-hidden="true" /></button>
    {open && <Sizes repo={row.repo} local={local} ask={ask} />}
  </li>;
}

const strataWords = (row: StrataRow, machine: LocalMachine) => row.verdict === "disk" ? `Needs ${bytes(row.download)} of disk, ${bytes(machine.disk.free)} is free` : row.verdict === "good" ? "Fits this computer" : row.verdict === "slow" ? "Runs, may be slow" : row.words || "Too big for this computer";
const rank = { good: 0, slow: 1, disk: 2, no: 3 };
function StrataList({ local, ask, words }: { local: LocalStatus; ask: LocalAsk; words: string }) {
  const engine = local.engines.find(row => row.id === "strata")!, installing = local.jobs.some(row => row.id === "engine:strata" && row.state !== "failed");
  const [rows, setRows] = useState<StrataRow[]>();
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<string>();
  const have = local.models.filter(row => row.engine === "strata").length;
  useEffect(() => { if (engine.installed) void ask({ op: "local-strata" }).then(reply => { setRows(reply?.strata); setFailed(!reply?.strata); }); }, [ask, engine.installed, have]);
  const families = useMemo(() => {
    const found = new Map<string, StrataRow[]>();
    for (const row of rows ?? []) if (`${row.familyTitle} ${row.family} ${row.model}`.toLowerCase().includes(words.toLowerCase())) found.set(row.family, [...found.get(row.family) ?? [], row]);
    const best = (list: StrataRow[]) => Math.min(...list.map(row => rank[row.verdict]));
    return [...found.values()].map(list => list.sort((a, b) => rank[a.verdict] - rank[b.verdict] || a.download - b.download)).sort((a, b) => best(a) - best(b) || a[0].download - b[0].download);
  }, [rows, words]);
  if (!engine.installed) return <div className="local-list"><div className="local-row"><span className="local-copy"><strong>Strata is not installed</strong>
    <small>It runs mixture models many times larger than your graphics memory, from a list its authors prepared. Free and open source, about 100 MB.</small></span>
    <Button size="sm" disabled={installing} onClick={() => void ask({ op: "local-engine", engine: "strata", action: "install" })}>{installing ? "Installing…" : "Install Strata"}</Button></div></div>;
  if (failed) return null;
  if (!rows) return <SettingsSkeleton />;
  if (!families.length) return <p className="local-note">Nothing in Strata’s list matches.</p>;
  return <ul className="local-list" aria-label="Strata models">{families.map(([first, ...rest]) => <li key={first.family} className="local-hit">
    <button type="button" className="local-row" aria-expanded={open === first.family} onClick={() => setOpen(open === first.family ? undefined : first.family)}>
      <span className="local-copy"><strong>{first.familyTitle} <span>from {bytes(first.download)}</span></strong><small>{[strataWords(first, local.machine), first.images && "pictures", `${rest.length + 1} ${rest.length ? "sizes" : "size"}`].filter(Boolean).join(" · ")}</small></span>
      <CaretDownIcon aria-hidden="true" /></button>
    {open === first.family && <div className="local-sizes"><ul>{[first, ...rest].map(row => {
      const id = `strata/${row.family}:${row.model}`, job = local.jobs.find(item => item.id === id && item.state !== "failed"), here = local.models.some(item => item.id === id);
      return <li key={row.model} data-place={row.verdict === "no" ? "none" : undefined}><div className="local-row">
        <span className="local-copy"><strong>{row.model}{row.recommended && <span className="local-best">Strata suggests</span>}</strong><small>{[row.about, strataWords(row, local.machine)].filter(Boolean).join(" · ")}</small></span>
        <span className="local-size">{bytes(row.download)}</span>
        <span className="local-actions"><Button size="sm" variant={here ? "ghost-muted" : "outline"} disabled={here || !!job || row.verdict === "disk" || row.verdict === "no"} aria-label={`Download ${row.familyTitle} ${row.model}`}
          onClick={() => void ask({ op: "local-strata-get", family: row.family, model: row.model })}>{here ? "On this computer" : job ? "Downloading…" : "Download"}</Button></span>
      </div></li>;
    })}</ul></div>}
  </li>)}</ul>;
}

export function LocalFind({ local, ask, openEngine }: { local: LocalStatus; ask: LocalAsk; openEngine: () => void }) {
  const [source, setSource] = useState<"hub" | "strata">("hub");
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ words: string; hits?: LocalHit[] }>();
  const [open, setOpen] = useState<string>();
  const words = query.trim();
  // a game or a render running now makes every suggestion smaller than this computer deserves
  const taken = discrete(local.machine).reduce((sum, gpu) => sum + (gpu.shared ? 0 : gpu.used), 0);
  useEffect(() => {
    if (source !== "hub" || words.length < 2) { setFound(undefined); return; }
    let live = true;
    const timer = setTimeout(() => void ask({ op: "local-search", query: words }).then(reply => { if (live) { setFound({ words, hits: reply?.localHits }); setOpen(reply?.localHits?.length === 1 ? reply.localHits[0].repo : undefined); } }), 350);
    return () => { live = false; clearTimeout(timer); };
  }, [ask, words, source]);
  return <>
    <div className="local-tools"><label className="local-search" data-setting="local-find"><MagnifyingGlassIcon aria-hidden="true" />
      <input type="search" value={query} spellCheck={false} aria-label={source === "hub" ? "Search models" : "Search Strata’s list"} placeholder={source === "hub" ? "Search models, or paste a huggingface.co link" : "Search Strata’s list"} onChange={event => setQuery(event.target.value)} /></label>
      <div className="reading-sizes" role="group" aria-label="Where to look">
        {([["hub", "Hugging Face"], ["strata", "Strata’s list"]] as const).map(([id, label]) => <button type="button" key={id} aria-pressed={source === id} onClick={() => { setSource(id); setQuery(""); }}>{label}</button>)}
      </div></div>
    {taken > 2 * 1024 ** 3 && <p className="local-note">Other apps hold {memory(taken)} of your graphics memory now, so less fits. Close them to see what this computer can really run.</p>}
    {source === "strata" ? <StrataList local={local} ask={ask} words={words} />
      : words.length < 2 ? <section aria-label="Suggestions"><div className="settings-section-heading"><h2>Suggested for this computer</h2>
        <p>Current models that can use Ryoni’s tools, each in the size that suits the memory free now.{!local.engines[0].installed && " The first download brings the llama.cpp engine with it."}</p></div>
        <Picks local={local} ask={ask} /></section>
      : !found ? <SettingsSkeleton />
      : !found.hits ? null
      : !found.hits.length ? <p className="local-note">No GGUF model matches “{found.words}”. Try a shorter name.</p>
      : <ul className="local-list" aria-label="Search results" aria-busy={found.words !== words || undefined}>{found.hits.map(row => <Hit key={row.repo} row={row} local={local} ask={ask} open={open === row.repo} toggle={() => setOpen(open === row.repo ? undefined : row.repo)} />)}</ul>}
    {local.engines[0].problem && <p className="local-note">{local.engines[0].problem} <button type="button" className="local-link" onClick={openEngine}>Engine and settings</button></p>}
  </>;
}
