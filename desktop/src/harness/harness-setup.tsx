import { ArrowSquareOutIcon, MagnifyingGlassIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { EngineCall } from "../engine-api";
import { Button } from "../ui/button";
import { type HarnessId, type HarnessSetup as Setup, type HarnessStatus, type SignIn } from "./harness-api";

type LoginId = "claude" | "codex" | "opencode";
export const setupHarnesses: HarnessId[] = ["claude", "codex", "opencode"];
// ponytail: the model picker sets this just before it opens Settings, so that harness's sign-in opens with it
export const openSetupNext: { id?: HarnessId } = {};

/** A sign-in that runs in the engine: start it, show its link and code, take a pasted code, follow it to the end. */
export function useSignIn(call: EngineCall, id: HarnessId, done: (signin: SignIn) => void) {
  const [signin, setSignin] = useState<SignIn>();
  const [notice, setNotice] = useState("");
  const waiting = signin?.state === "waiting";
  const opened = useRef("");
  const settle = (next: SignIn) => {
    setSignin(next);
    // the page opens once, from here: the harness's own command is told not to open one
    if (next.state === "waiting" && next.url && opened.current !== next.url) { opened.current = next.url; void window.ryoni?.openDocumentLink(next.url); }
    if (next.state === "done") { setNotice(""); done(next); }
    if (next.state === "failed") setNotice(next.message ?? "Sign-in did not finish.");
  };
  useEffect(() => {
    if (!waiting || !signin) return;
    const timer = setInterval(() => void call({ op: "harness-signin-status", id, provider: signin.provider })
      .then(reply => { if (reply?.signin) settle(reply.signin); }).catch(() => undefined), 1500);
    return () => clearInterval(timer);
  }, [waiting, signin?.provider, id, call]);
  async function begin(provider: string, method?: string, key?: string) {
    setNotice("");
    const reply = await call({ op: "harness-signin", id, provider, method, key }).catch((error: Error) => { setNotice(error.message || "Sign-in did not start."); return undefined; });
    if (reply?.signin) settle(reply.signin);
  }
  async function code(value: string) {
    if (!signin) return;
    const reply = await call({ op: "harness-signin-code", id, provider: signin.provider, code: value }).catch(() => undefined);
    if (reply?.signin) settle(reply.signin);
  }
  return { signin, waiting, notice, setNotice, begin, code };
}

/** The link, the device code and the paste field of a sign-in in progress. */
export function SignInProgress({ signin, sendCode }: { signin: SignIn; sendCode: (code: string) => void }) {
  const [code, setCode] = useState("");
  const send = () => { if (code.trim().length >= 4) { sendCode(code.trim()); setCode(""); } };
  return <div className="ryoni-signin" role="status">
    {signin.userCode ? <p>Enter <strong className="ryoni-signin-code">{signin.userCode}</strong> on the page that opened.</p>
      : <p>{signin.message ?? "Finish signing in in your browser."}</p>}
    {signin.url && <Button size="sm" variant="ghost-muted" onClick={() => void window.ryoni?.openDocumentLink(signin.url!)}>Open the sign-in page again <ArrowSquareOutIcon /></Button>}
    {signin.needsCode && <div className="harness-paste">
      <label className="field"><span>Or paste the code the browser shows</span>
        <input value={code} onChange={event => setCode(event.target.value)} autoComplete="off" spellCheck={false} maxLength={4096}
          onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); send(); } }} /></label>
      <Button size="sm" disabled={code.trim().length < 4} onClick={send}>Finish</Button>
    </div>}
  </div>;
}

function KeyForm({ label, busy, save }: { label: string; busy: boolean; save: (key: string) => void }) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const key = String(new FormData(event.currentTarget).get("key") ?? "").trim();
    event.currentTarget.reset();
    if (key) save(key);
  }
  return <form className="harness-paste" onSubmit={submit}>
    <label className="field"><span>{label}</span>
      <input name="key" type="password" autoComplete="off" spellCheck={false} required minLength={6} maxLength={8192} placeholder="Paste the key" disabled={busy} /></label>
    <Button type="submit" size="sm" variant="outline" disabled={busy}>Save key</Button>
  </form>;
}

/** Sign Claude Code, Codex or OpenCode in from here, through each one's own sign-in. */
export function HarnessSetup({ row, call, refresh }: { row: HarnessStatus; call: EngineCall; refresh: () => void }) {
  const id = row.id as LoginId;
  const [busy, setBusy] = useState(false);
  const [setup, setSetup] = useState<Setup>();
  const [version, setVersion] = useState(0);
  const flow = useSignIn(call, id, () => { flow.setNotice("Signed in."); refresh(); setVersion(value => value + 1); });
  useEffect(() => {
    if (id !== "opencode") return;
    void call({ op: "harness-setup", id }).then(reply => setSetup(reply?.setup), () => flow.setNotice("OpenCode did not answer. Check again in a moment."));
  }, [id, call, version]);

  async function signOut(provider?: string) {
    setBusy(true);
    flow.setNotice("");
    await call({ op: "harness-signout", id, provider }).then(() => { refresh(); setVersion(value => value + 1); }, () => flow.setNotice("Could not sign out."));
    setBusy(false);
  }

  return <div className="harness-setup">
    {id === "claude" && <>
      <p>{row.signedIn ? `Signed in${row.account ? ` as ${row.account}` : ""}.` : "Sign in with your Claude plan, or an Anthropic Console account billed per use."}</p>
      <div className="harness-actions">
        <Button size="sm" disabled={flow.waiting} onClick={() => void flow.begin("anthropic")}>{row.signedIn ? "Switch account" : "Sign in with Claude"}</Button>
        <Button size="sm" variant="ghost" disabled={flow.waiting} onClick={() => void flow.begin("anthropic", "console")}>Use Anthropic Console</Button>
        {row.signedIn && <Button size="sm" variant="ghost-destructive" disabled={busy} onClick={() => void signOut()}>Sign out</Button>}
      </div>
    </>}
    {id === "codex" && <>
      <p>{row.signedIn ? `Signed in${row.account ? ` as ${row.account}` : ""}.` : "Sign in with your ChatGPT plan, or save an OpenAI API key."}</p>
      <div className="harness-actions">
        <Button size="sm" disabled={flow.waiting} onClick={() => void flow.begin("openai")}>{row.signedIn ? "Switch account" : "Sign in with ChatGPT"}</Button>
        {row.signedIn && <Button size="sm" variant="ghost-destructive" disabled={busy} onClick={() => void signOut()}>Sign out</Button>}
      </div>
      {!flow.waiting && <KeyForm label="OpenAI API key" busy={busy} save={key => void flow.begin("openai", "key", key)} />}
    </>}
    {id === "opencode" && <OpenCodeProviders setup={setup} waiting={flow.waiting} busy={busy} begin={flow.begin} signOut={signOut} />}
    {flow.waiting && flow.signin && <SignInProgress signin={flow.signin} sendCode={value => void flow.code(value)} />}
    {flow.notice && <p role="status" className="harness-notice">{flow.notice}</p>}
  </div>;
}

export function OpenCodeProviders({ setup, waiting, busy, begin, signOut }: {
  setup?: Setup; waiting: boolean; busy: boolean; begin: (provider: string, method?: string, key?: string) => Promise<void>; signOut: (provider: string) => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string>();
  if (!setup) return <p>Reading OpenCode’s providers…</p>;
  const saved = setup.providers.filter(item => item.saved);
  const words = query.trim().toLowerCase();
  const matches = setup.providers.filter(item => !item.saved && (!words || `${item.name} ${item.id}`.toLowerCase().includes(words))).slice(0, 12);
  const chosen = setup.providers.find(item => item.id === picked);
  return <>
    <p>OpenCode keeps its own sign-ins, apart from Ryoni’s providers. Its free models need none: pick OpenCode in any chat.</p>
    {saved.length > 0 && <ul className="harness-signed">{saved.map(item => <li key={item.id}>{item.name}
      <Button size="icon-micro" variant="ghost-muted" aria-label={`Sign OpenCode out of ${item.name}`} disabled={busy} onClick={() => void signOut(item.id)}><XIcon /></Button></li>)}</ul>}
    {setup.providers.length > 0 && <label className="acp-search"><MagnifyingGlassIcon aria-hidden="true" />
      <input value={query} onChange={event => setQuery(event.target.value)} placeholder={`Search ${setup.providers.length} providers OpenCode knows`} aria-label="Search OpenCode's providers" /></label>}
    <div className="harness-choices">{matches.map(item => <button type="button" key={item.id} aria-pressed={picked === item.id} onClick={() => setPicked(item.id)}>
      {item.name}{item.connected && <small>connected</small>}</button>)}</div>
    {chosen && !waiting && <div className="harness-provider">
      <strong>{chosen.name}</strong>
      {chosen.browser.length > 0 && <div className="harness-actions">{chosen.browser.map((way, at) =>
        <Button key={way.index} size="sm" variant={at ? "outline" : undefined} onClick={() => void begin(chosen.id, String(way.index))}>{way.label}</Button>)}</div>}
      <KeyForm label={`${chosen.name} API key`} busy={busy} save={key => void begin(chosen.id, "key", key)} />
    </div>}
  </>;
}
