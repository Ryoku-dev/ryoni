import type { Message } from "../model";
import type { ChatImageRef } from "../chat-images-api";
import type { ShownMedia } from "../shown-media-api";

export type OmpActivityState = "running" | "complete" | "error" | "cancelled" | "denied";

export interface OmpSource {
  url: string;
  title: string;
  snippet?: string;
  /** og:site_name, when the page gave one. */
  site?: string;
  /** Cached in the engine, so a result page is never hotlinked from the chat. */
  image?: ChatImageRef;
  favicon?: ChatImageRef;
  price?: number;
  currency?: string;
  rating?: number;
  /** When the engine last read this page, ISO 8601. */
  readAt?: string;
  /** The date the page states for itself, YYYY-MM or YYYY-MM-DD. readAt is only when we looked. */
  pageDate?: string;
  /** The agent opened this page with web_read. readAt alone also marks the engine's own search prefetch. */
  opened?: boolean;
  /** The page a price was read off, when it is not the address the search returned. */
  priceUrl?: string;
  /** The page prices a product, so its card may talk about a price at all. */
  listing?: boolean;
}

/** One card of the answer itself, not a source behind it. */
export interface OmpPick {
  name: string;
  /** Why this one made the list. A card without a reason is not a recommendation. */
  why: string;
  /** Missing when the page is not one the chat may open. The card still shows. */
  url?: string;
  price?: number;
  /** The page behind the card prices a product. Only then does a missing price show a note. */
  product?: boolean;
  /** How the price on the card is known: "model" when only the model gave one, else the page's host. */
  priceSource?: string;
  /** When the engine read that price, ISO 8601. The same provenance a page card carries. */
  readAt?: string;
  /** The date the price's page states for itself. */
  pageDate?: string;
  /** Drawn from an article that names the pick. The card says so and shows no price. */
  article?: boolean;
  currency?: string;
  rating?: number;
  badge?: string;
  /** Cached in the engine, so a shop page is never hotlinked from the chat. */
  image?: ChatImageRef;
  /** The site's own mark, shown on a short card that has no picture of its product. */
  favicon?: ChatImageRef;
}

/** One page an agent read, shown in the chat as a card. */
export interface OmpPage {
  url: string;
  title: string;
  site?: string;
  description?: string;
  price?: number;
  currency?: string;
  /** Cached in the engine, so the page is never hotlinked from the chat. */
  image?: ChatImageRef;
  favicon?: ChatImageRef;
  /** When the engine read this page, ISO 8601. */
  readAt?: string;
  pageDate?: string;
  /** The site refused automated reading, so the card offers to open it in the browser. */
  blocked?: boolean;
  blockedReason?: string;
}

export interface ProwlReference {
  path: string;
  start?: number;
  end?: number;
}

export interface ProwlActivity {
  operation?: string;
  references?: ProwlReference[];
  more?: boolean;
  empty?: boolean;
  error?: string;
}

export interface OmpPicture {
  title: string;
  page: string;
  site?: string;
  width?: number;
  height?: number;
  thumb: ChatImageRef;
}

export interface OmpActivity {
  id: string;
  kind: "tool" | "subagent" | "reasoning";
  name: string;
  state: OmpActivityState;
  summary?: string;
  /** One line of the tool's own failure text, kept so a red row says why. */
  error?: string;
  /** The owner said no to this step. It is not a failure and carries no error text. */
  denied?: true;
  /** Exit code a command reported. Set means it ran, so a non-zero one is not a failed tool. */
  exit?: number;
  /** The end of what a command printed, so its step can be opened and read. */
  output?: string;
  provider?: string;
  startedAt?: number;
  endedAt?: number;
  mode?: "help" | "execute";
  sources?: OmpSource[];
  picks?: OmpPick[];
  gallery?: OmpPicture[];
  page?: OmpPage;
  prowl?: ProwlActivity;
  visual?: "browser" | "computer" | "machine";
  images?: ChatImageRef[];
  shown?: ShownMedia;
  resultFile?: string;
  /** A file the bot read or wrote, whole path. */
  touched?: string;
  children?: OmpActivity[];
}

export type OmpOutputPart =
  | { id: string; kind: "text" | "thinking"; text: string }
  | { id: string; kind: "activity"; activity: OmpActivity }
  | { id: string; kind: "prompt"; message: OmpTranscriptMessage };

export interface OmpTranscriptMessage extends Message {
  activity?: OmpActivity[];
  sequence?: ({ kind: "text"; text: string } | { kind: "activity"; id: string })[];
  promptId?: string;
  /** When OMP finished writing the message. `at` is when it started. */
  endedAt?: number;
  /** A goal this chat finished, with how the agent checked it. */
  goalDone?: { objective: string; evidence: string };
  /** How long this message waited for a usage limit before its answer went on. */
  waited?: number;
  /** The turn ended here because Stop cut the reply. */
  stopped?: boolean;
  /** Files the turn wrote, set when its steps were folded away from the answer. */
  made?: string[];
  /** Set when the turn's steps were folded away from the answer: the pages those steps read. */
  sources?: OmpSource[];
}

// An `sk-` prefix alone is not a key: it also starts product names like SK hynix.
// Read URLs use only these shapes; display links can also hide likely opaque path tokens.
const secretPath = /(?:secret|password|token|api[_ -]?key|authorization)["']?\s*[:=]\s*\S+|\b(?:sk-(?:(?:proj|ant)-[\w-]{20,}|[a-z0-9]{20,})|gh[pousr]_\w{12,}|github_pat_\w{12,}|AKIA[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]+)|-----BEGIN/iu;
export const credentialShape = (address: string) => secretPath.test(address);
// A named parameter is a credential whatever its value: an OAuth code, a signed query, a session id. The shapes
// above want entropy, so `?code=1` passes them, and it is still a token the reader should not send on. This one
// judges a link only, where a false hit costs a shorter address: `?key=a-minor` and `?area_code=91` are ordinary
// pages to fetch, and read.ts and picks.ts keep refusing on the shapes above alone. A name is read whole, so
// `private_token=` counts and `area=` or `qrcode=` do not.
const namedSecret = /(?:^|[?&#])(?:[a-z0-9]+[-_])*(?:signature|sig|token|key|secret|password|passwd|session|credential|code|auth|private)(?:[-_][a-z0-9]+)*=|(?:^|[?&#])x-amz-[a-z0-9_-]+/iu;

function tokenRun(segment: string) {
  for (const { 0: run } of segment.matchAll(/[A-Za-z0-9_-]+/gu)) {
    const upper = run.match(/[A-Z]/gu)?.length ?? 0;
    const lower = run.match(/[a-z]/gu)?.length ?? 0;
    const parts = run.split(/[-_]+/u).filter(Boolean);
    if (run.length >= 43 && lower >= 5 && upper - parts.filter(part => /^[A-Z]/u.test(part)).length >= 5) return true;
    if (parts.some(part => /^[a-f0-9]{64,}$/iu.test(part) ||
      part.length >= 20 && /\d/u.test(part) && /[a-z]/u.test(part) && /[A-Z]/u.test(part))) return true;
    if (run.length >= 65) {
      const words = parts.filter(part => /^[a-z]{2,}$/iu.test(part)).length;
      if (words < 3 || words < parts.length * 0.6 || upper + lower < run.length * 0.5) return true;
    }
  }
  return false;
}

export function credentialInLink(url: URL, pathOnly = false) {
  const address = pathOnly ? url.pathname : url.href;
  try {
    return credentialShape(address) || credentialShape(decodeURIComponent(address)) ||
      url.pathname.split("/").some(part => tokenRun(decodeURIComponent(part)));
  } catch { return true; }
}

// Plain http opens a public name, never an address written as a number: that is how an owner reaches their own
// router, and `127.0.0.1.evil.example` is how a page pretends to be the machine next door. The engine refuses to
// fetch both (publicUrl in engine/src/harness/ryoni/web.ts); loopback stays allowed by the caller above, because
// it is the dev server this very bot started.
function publicHttpHost(host: string) {
  const name = host.replace(/\.$/u, "");
  return !/^\d{1,3}(?:\.\d{1,3}){3}/u.test(name) && !/[:[\]]/u.test(name)
    && !/(?:^|\.)(?:localhost|local|internal|test|invalid|onion)$/u.test(name)
    && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/iu.test(name);
}

/** A link is judged on more than a read is: the shapes above, plus a parameter that names a credential. */
const linkSecret = (address: string) => credentialShape(address) || namedSecret.test(address);

function browserLink(value: unknown, preview: boolean, cut = false) {
  if (typeof value !== "string" || value.length > 2500) return undefined;
  try {
    const url = new URL(value);
    const local = preview && url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    // The path itself is a credential, so there is no safe address left to open: no link, as before.
    if (url.protocol !== "https:" && !(local || (preview && url.protocol === "http:" && publicHttpHost(url.hostname)))
      || url.username || url.password || credentialInLink(url, true)) return undefined;
    // The rest of the address opens as it was written, unless it carries a secret: then it falls back to the
    // page alone. A query value is tested on its own and decoded, because `?next=%74oken%3Dx` is a token.
    let secret = cut || credentialInLink(url) || namedSecret.test(url.href);
    for (const part of url.searchParams.values()) {
      if (linkSecret(part)) { secret = true; break; }
      try { if (linkSecret(decodeURIComponent(part))) { secret = true; break; } } catch { secret = true; }
    }
    if (secret) {
      url.search = "";
      url.hash = "";
    }
    return url.href;
  } catch { return undefined; }
}

export const ompSourceUrl = (value: unknown) => browserLink(value, false);
/** Loopback development servers and plain http sites open only when a reader clicks a chat link. */
export const chatBrowserUrl = (value: unknown) => browserLink(value, true);
/** Words on the screen are not a click: a summary shows the page, never what the page was asked for. */
export const shownLinkUrl = (value: unknown) => browserLink(value, false, true);

/** Only the project file viewer opens these. The engine also checks the resolved path on disk. */
export function projectCitation(value?: string, cwd?: string) {
  if (!value || value.length > 4096) return;
  let path: string;
  try { path = decodeURIComponent(value); } catch { return; }
  if (cwd && path.startsWith(cwd + "/")) path = path.slice(cwd.length + 1);
  path = path.replace(/^\.\//, "");
  const anchor = /(?::|#L)([1-9]\d{0,7})(?:-L?\d+)?$/.exec(path);
  if (anchor) path = path.slice(0, anchor.index);
  if (!path || /[:?#\\\x00-\x1f]/.test(path) || path.split("/").some(part => !part || part === "." || part === "..")) return;
  return { path, line: anchor ? Number(anchor[1]) : undefined };
}
