import type { OmpActivity, OmpSource } from "../chat/transcript-api";

// A researcher reads an answer to check it, so every claim has to say where it came from. When the
// model wrote its own links we leave the answer alone. When it did not, the pages this turn already
// read are close at hand in the step rows, and the renderer puts a numbered chip on the paragraph
// that names one. Nothing here invents a link: a chip only ever points at a page the agent read.

const host = (url: string) => {
  try { return new URL(url).hostname.replace(/^www\./u, ""); } catch { return ""; }
};

const words = (value: string) => value.toLowerCase().split(/[^\p{L}\p{N}.-]+/u).filter(word => word.length > 2);

/**
 * The pages this turn opened, in the order the owner would check them: what a search returned, what a
 * read landed on, and the listing behind each pick. Deduplicated by address.
 */
export function citedSources(rows: readonly OmpActivity[]): OmpSource[] {
  const found = new Map<string, OmpSource>();
  const add = (source: OmpSource) => {
    const url = source.url && /^https?:\/\//iu.test(source.url) ? source.url : undefined;
    if (!url || !source.title) return;
    const had = found.get(url);
    // A search row seen first must not hide that a later read opened the same page.
    if (had) { if (source.opened) had.opened = true; return; }
    found.set(url, { ...source, url });
  };
  for (const row of rows) {
    if (row.state === "error") continue;
    for (const source of row.sources ?? []) add(source);
    if (row.page && !row.page.blocked) add({ url: row.page.url, title: row.page.title, readAt: row.page.readAt, pageDate: row.page.pageDate, opened: true });
    for (const pick of row.picks ?? []) if (pick.url) add({ url: pick.url, title: pick.name });
  }
  return [...found.values()];
}

const pageKey = (url: string) => {
  try { const u = new URL(url); return `${u.hostname.replace(/^www\./u, "")}${u.pathname.replace(/\/+$/u, "")}${u.search}`.toLowerCase(); } catch { return url; }
};

/** Whether this turn read or searched the page a reply links to; one it did not says so in its tooltip. A link to
 * this machine, like the dev server the bot started, is the project's own and never an invented page. */
export const isTurnPage = (url: string, sources: readonly OmpSource[]) =>
  !/^https?:\/\//iu.test(url) || /^https?:\/\/(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?(?:[/?#]|$)/iu.test(url)
  || sources.some(source => pageKey(source.url) === pageKey(url));

/** The pages the agent opened, else the ones the search read, so a fact with no named site can still be traced. */
export function readSources(sources: readonly OmpSource[], most = 4) {
  const opened = sources.filter(source => source.opened);
  // A news turn often only searches: the pages the engine read for the cards still back the answer.
  return (opened.length ? opened : sources.filter(source => source.readAt)).slice(0, most);
}

/** True when the answer already carries a link the model wrote, so no chip is owed. */
export function linksOwnAnswer(text: string) {
  return text.split("`").filter((_, index) => index % 2 === 0).some(part => /\[[^\]]*\]\(\s*https?:\/\/[^)]+\)/iu.test(part)
    || /https?:\/\/\S+\s*[\]\)]?<[^\s>]+>/iu.test(part));
}

/**
 * The sources this paragraph names that no earlier paragraph named: the site's own host in the
 * sentence, or a run of at least three of the words of its title.
 */
export function citesIn(paragraph: string, sources: readonly OmpSource[], used: ReadonlySet<string>) {
  const text = paragraph.toLowerCase(), hostish = text.replace(/\s+/gu, " ");
  return sources.filter(source => {
    if (used.has(source.url)) return false;
    const site = host(source.url);
    // The host must stand alone: "design.com" is not "ign.com", and "ign.community" is not either.
    if (site && new RegExp(`(?<![\\p{L}\\p{N}-])${site.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?![\\p{L}\\p{N}-])`, "u").test(hostish)) return true;
    const title = words(source.title ?? "");
    if (title.length < 3) return false;
    const body = hostish.replace(/[^^\p{L}\p{N}]+/gu, " ");
    return title.some((word, at) => at + 2 < title.length
      && body.includes(`${word} ${title[at + 1]} ${title[at + 2]}`.toLowerCase()));
  });
}

// News answers name outlets they never opened, which reads as if each had been checked. Only outlets
// the model names in the text are looked for, and only against pages this turn read. A page the engine
// prefetched during search counts as read: its card says "Just read", so the footer must agree.
const outlets: [string, string, RegExp][] = [
  ["Reuters", "reuters.com", /\breuters\b/iu], ["BBC", "bbc.", /\bBBC\b/u], ["AP", "apnews.com", /\b(?:AP News|Associated Press)\b|\bAP(?= (?:reports?|reported|says|said|writes|poll)\b)|\b(?:according to|per|via) AP\b/u],
  ["CNN", "cnn.com", /\bCNN\b/u], ["The New York Times", "nytimes.com", /\b(?:New York Times|NYT)\b/u],
  ["WSJ", "wsj.com", /\b(?:WSJ|Wall Street Journal)\b/u], ["The Guardian", "theguardian.com", /\bthe Guardian\b/iu],
  ["Bloomberg", "bloomberg.com", /\bBloomberg News\b/u], ["Al Jazeera", "aljazeera.com", /\bAl Jazeera\b/u],
  ["The Washington Post", "washingtonpost.com", /\bWashington Post\b/u], ["CNBC", "cnbc.com", /\bCNBC\b/u],
  ["Fox News", "foxnews.com", /\bFox News\b/u], ["NBC News", "nbcnews.com", /\bNBC News\b/u], ["Forbes", "forbes.com", /\bForbes magazine\b/iu],
  ["The Verge", "theverge.com", /\bThe Verge\b/u], ["TechCrunch", "techcrunch.com", /\bTechCrunch\b/iu], ["Wired", "wired.com", /\bWired magazine\b/iu],
  ["USA Today", "usatoday.com", /\bUSA Today\b/iu], ["CBS News", "cbsnews.com", /\bCBS News\b/u], ["Axios", "axios.com", /\bAxios\b/u],
  ["The Hill", "thehill.com", /\bThe Hill\b/u], ["Barron's", "barrons.com", /\bBarron['\u2019]?s\b/u],
];

/** Outlets the answer names that no page this turn opened belongs to. */
export function unreadOutlets(text: string, sources: readonly OmpSource[]) {
  const opened = sources.filter(source => source.opened || source.readAt).map(source => host(source.url));
  return outlets.filter(([, domain, name]) => name.test(text) && !opened.some(site => site.includes(domain.replace(/\.$/u, "")))).map(([label]) => label);
}
