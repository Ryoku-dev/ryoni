import { AtIcon as AtSign, BookOpenIcon, XIcon as X } from "@phosphor-icons/react";
import { useEffect, useEffectEvent, useId, useRef, useState, type RefObject } from "react";
import type { ComposerInputHandle } from "./chat-composer-input";
import type { ComposerSelection } from "./composer-document";
import { parseRyoniChatLink } from "../chat-links-api";
import type { ComposerMentionOption, ComposerMentionScope } from "../composer-mentions-api";
import type { EngineCall } from "../engine-api";
import { contextIcons as icons } from "../lib/context-drag";
import "./composer-mentions.css";

const storeKey = "ryoni.composer-mentions";
const limit = 12;
const kinds = { bot: "Bot", chat: "Chat", folder: "Folder", file: "File" };
const unique = (ref: ComposerMentionOption) => `${ref.kind}:${ref.botId ?? ""}:${ref.id}`;

function loadDrafts(): Record<string, ComposerMentionOption[]> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(storeKey) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, refs]) => Array.isArray(refs)).map(([id, refs]) => [id,
      (refs as ComposerMentionOption[]).filter(ref => ref && typeof ref.id === "string" && typeof ref.label === "string" && Object.hasOwn(icons, ref.kind)).slice(0, limit)]));
  } catch { return {}; }
}

/** The references a sent message carried. Chats open when clicked. */
export function SentReferences({ references }: { references?: ComposerMentionOption[] }) {
  if (!references?.length) return null;
  return <div className="sent-references" aria-label="Referenced context">{references.map(ref => {
    const Icon = icons[ref.kind], content = <><Icon size={12} /><span>{ref.label}</span></>;
    return ref.kind === "chat" ? <button key={unique(ref)} type="button" className="composer-reference" title={`Open ${ref.label}`}
      onClick={() => window.dispatchEvent(new CustomEvent("ryoni:open-thread", { detail: ref.botId ? { kind: "bot", botId: ref.botId, id: ref.id } : { kind: "omp", id: ref.id } }))}>{content}</button>
      : <span key={unique(ref)} className="composer-reference" title={ref.kind === "bot" ? ref.label : ref.id}>{content}</span>;
  })}</div>;
}

export function SentSkill({ name, text }: { name: string; text: string }) {
  return <details className="sent-skill"><summary className="composer-reference" title="Show the skill’s instructions"><BookOpenIcon size={12} /><span>{name}</span></summary><pre>{text}</pre></details>;
}

export function useComposerMentions({ value, change, identity, scope, input, call, enabled = true }: {
  value: string; change: (value: string) => void; identity: string; scope: ComposerMentionScope;
  input: RefObject<ComposerInputHandle | null>; call: EngineCall; enabled?: boolean;
}) {
  const menuId = useId();
  const [drafts, setDrafts] = useState(loadDrafts);
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  const [focused, setFocused] = useState(false);
  const [caret, setCaret] = useState(0);
  const [dismissed, setDismissed] = useState("");
  const [active, setActive] = useState(0);
  const [full, setFull] = useState("");
  const [lookup, setLookup] = useState<{ key: string; rows: ComposerMentionOption[] }>();
  const scopeId = "botId" in scope ? scope.botId : "chatId" in scope ? scope.chatId : scope.cwd;
  const search = useEffectEvent((query: string) => call({ op: "mention-search", scope, query }));
  const candidate = enabled && focused && identity && !/^\s*\//.test(value) ? /(^|[\s([{])@([^\n@]{0,100})$/u.exec(value.slice(0, caret)) : undefined;
  const query = candidate?.[2] ?? "";
  const key = candidate ? `${identity}:${scopeId}:${caret}:${query}` : "";
  const open = !!key && dismissed !== key;
  // The chat you are in cannot be its own context: picking it took the typed words and added nothing.
  const options = lookup?.key === key ? lookup.rows.filter(row => row.kind !== "chat" || !identity.endsWith(row.id)) : [];
  const selected = drafts[identity] ?? [];

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const reply = await search(query);
      if (!cancelled) {
        setLookup({ key, rows: reply?.mentionOptions ?? [] });
        setActive(0);
      }
    }, 110);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [key, open, query]);

  useEffect(() => {
    if (open) document.getElementById(`${menuId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active, menuId, open, lookup]);

  function store(refs: ComposerMentionOption[], moveTo?: string) {
    const next = { ...draftsRef.current };
    if (moveTo) next[moveTo] = selected;
    if (refs.length) next[identity] = refs;
    else delete next[identity];
    draftsRef.current = next;
    setDrafts(next);
    setFull("");
    try { localStorage.setItem(storeKey, JSON.stringify(Object.fromEntries(Object.entries(next).slice(-60)))); }
    catch { /* Keep the current draft in memory if local storage is unavailable. */ }
  }

  function add(option: ComposerMentionOption) {
    const refs = draftsRef.current[identity] ?? [];
    if (refs.some(ref => unique(ref) === unique(option)) || (option.kind === "chat" && identity.endsWith(option.id))) return;
    if (refs.length >= limit) setFull(identity);
    else store([...refs, option]);
  }

  const receive = useEffectEvent((event: Event) => {
    if (!enabled || !identity) return;
    add((event as CustomEvent<ComposerMentionOption>).detail);
    // A menu gives the focus back to its button as it closes, so the composer asks for it afterwards.
    window.setTimeout(() => input.current?.focus(), 60);
  });
  useEffect(() => {
    const listen = (event: Event) => receive(event);
    window.addEventListener("ryoni:add-context", listen);
    return () => window.removeEventListener("ryoni:add-context", listen);
  }, []);

  function pick(option: ComposerMentionOption) {
    if (!candidate) return;
    add(option);
    const position = caret - query.length - 1;
    change(value.slice(0, position) + value.slice(caret));
    setDismissed(key);
    setCaret(position);
    requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(position, position); });
  }

  function keys(event: KeyboardEvent) {
    if (!open || event.isComposing) return false;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setDismissed(key);
      return true;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setActive(previous => Math.max(0, Math.min(options.length - 1, previous + (event.key === "ArrowDown" ? 1 : -1))));
      return true;
    }
    if ((event.key === "Tab" && options[active]) || (event.key === "Enter" && !event.shiftKey)) {
      event.preventDefault();
      if (options[active]) pick(options[active]);
      return true;
    }
    return false;
  }

  function paste(event: ClipboardEvent, { start, end }: ComposerSelection) {
    if (!enabled || !identity || selected.length >= limit) return false;
    const raw = event.clipboardData?.getData("text/plain") ?? "";
    const link = parseRyoniChatLink(raw.trim());
    if (!link || link.prompt) return false;
    event.preventDefault();
    void call({ op: "mention-search", scope, query: `chat:${link.id}` }).then(reply => {
      const match = reply?.mentionOptions?.find(item => item.id === link.id && item.botId === (link.kind === "bot" ? link.botId : undefined));
      if (match) add(match);
      else change(value.slice(0, start) + raw + value.slice(end));
    });
    return true;
  }

  return {
    selected,
    clear: (moveTo?: string) => { if (selected.length) store([], moveTo); },
    // A stopped turn hands back the references the owner had chosen for it.
    restore: (refs: ComposerMentionOption[]) => { if (refs.length && !selected.length) store(refs); },
    updateCaret: setCaret,
    openFocus: (offset: number) => { setFocused(true); setCaret(offset); },
    closeFocus: () => setFocused(false),
    keys,
    paste,
    inputAria: { "aria-autocomplete": "list" as const, "aria-controls": open ? menuId : undefined,
      "aria-activedescendant": open && options[active] ? `${menuId}-${active}` : undefined },
    chips: !!selected.length && <div className="composer-references" aria-label="Referenced context">
      {selected.map(ref => { const Icon = icons[ref.kind]; return <span key={unique(ref)} className="composer-reference" title={ref.detail ?? ref.label}>
        <Icon size={12} /><span>{ref.label}</span><button type="button" aria-label={`Remove reference ${ref.label}`} onClick={() => store(selected.filter(item => unique(item) !== unique(ref)))}><X size={12} /></button>
      </span>; })}
      {full === identity && <small role="status">A message can carry {limit} references. Remove one to add another.</small>}
    </div>,
    popup: open && <div className="composer-mentions">
      <header><AtSign size={13} /> Add context</header>
      <div className="composer-mentions-list" id={menuId} role="listbox" aria-label="Mention suggestions">
        {options.map((ref, index) => { const Icon = icons[ref.kind]; return <div key={unique(ref)} role="option" id={`${menuId}-${index}`}
          aria-selected={index === active} onMouseEnter={() => setActive(index)} onMouseDown={event => event.preventDefault()} onClick={() => pick(ref)}>
          <Icon size={14} /><div><strong>{ref.label}</strong>{ref.detail && <small>{ref.detail}</small>}</div><small>{kinds[ref.kind]}</small>
        </div>; })}
        {!options.length && <p>{lookup?.key === key ? "No matching context" : "Finding context…"}</p>}
      </div>
    </div>,
  };
}
