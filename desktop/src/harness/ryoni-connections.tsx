import { useEffect, useState, type FormEvent } from "react";
import type { EngineCall } from "../engine-api";
import { Button } from "../ui/button";
import { SettingsDialog } from "../ui/settings-dialog";
import { emberPlanPage, signInProviders, type CatalogEntry, type HarnessRequest, type HarnessStatus, type SignIn } from "./harness-api";

/** Connect one provider from Settings › Models: a key, a sign-in, Ember or a local server. */
export function RyoniConnections({ entry, row, busy, change, call, refresh, mode }: {
  entry: CatalogEntry; row: HarnessStatus; busy: boolean; change: (action: Extract<HarnessRequest, { id: "ryoni" }>) => Promise<boolean>;
  call: EngineCall; refresh: () => void;
  /** a provider with both shows only its plan sign-in, or only its key field */
  mode?: "plan" | "key";
}) {
  const provider = entry.id, name = entry.name;
  const [notice, setNotice] = useState("");
  const [deleting, setDeleting] = useState(false);
  const saved = entry.connected || row.connections?.includes(provider);
  const local = provider === "local";
  const localModel = row.models.find(item => item.provider === "local");
  const [host] = useState(() => window.ryoni?.currentEnvironment() ? "the SSH host" : "this computer");
  // a subscription signs in through the browser; one with no key field signs in only
  const signInLabel = mode === "key" ? undefined : signInProviders[provider] ?? (entry.subscription ? `Sign in with ${entry.subscription}` : undefined);
  const keyless = (mode === "plan" || !entry.key) && !!signInLabel;
  // Ember's key comes from the desktop's Ryoku Account, never from the person
  const ember = provider === "ember";
  const [signin, setSignin] = useState<SignIn>();
  const waiting = signin?.provider === provider && signin.state === "waiting";

  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void call({ op: "harness-signin-status", id: "ryoni", provider }).then(reply => {
      if (!reply?.signin) return;
      setSignin(reply.signin);
      if (reply.signin.state === "done") { setNotice(`Signed in to ${name}.`); refresh(); }
      if (reply.signin.state === "failed") setNotice(reply.signin.message ?? "Sign-in did not finish.");
    }).catch(() => undefined), 1500);
    return () => clearInterval(timer);
  }, [waiting, provider, call, refresh]);

  async function beginSignIn() {
    setNotice("");
    const reply = await call({ op: "harness-signin", id: "ryoni", provider }).catch(() => undefined);
    if (reply?.signin) setSignin(reply.signin);
    else setNotice("Sign-in did not start. Try again.");
  }

  const [code, setCode] = useState("");
  async function sendCode() {
    const reply = await call({ op: "harness-signin-code", id: "ryoni", provider, code: code.trim() }).catch(() => undefined);
    if (reply?.signin) setSignin(reply.signin);
    setCode("");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    const value = (name: string) => String(fields.get(name) ?? "").trim();
    if (!local) event.currentTarget.reset();
    setNotice("");
    const ok = await change({ op: "harness-connect", id: "ryoni", provider,
      ...(local ? { baseUrl: value("baseUrl"), model: value("model"), contextWindow: Number(value("contextWindow")) } : { apiKey: value("apiKey") }) });
    if (ok) setNotice(ember ? "Ember is on." : `${name} saved.`);
    else if (ember) setNotice("Sign in to your Ryoku Account in Ryoku Settings first.");
  }

  async function disconnect() {
    setNotice("");
    if (await change({ op: "harness-disconnect", id: "ryoni", provider })) setNotice(`${name} deleted.`);
  }

  return <form className="ryoni-connections" aria-label={`Connect ${name}`} onSubmit={save}>
    {local ? <>
      <label className="field"><span>Base URL</span>
        <input type="url" name="baseUrl" defaultValue={saved ? "" : "http://127.0.0.1:11434/v1"} placeholder="http://localhost:1234/v1"
          required maxLength={2048} disabled={busy} spellCheck={false} /></label>
      <label className="field"><span>Model ID</span>
        <input name="model" defaultValue={localModel?.id} maxLength={240}
          required pattern="\S+" disabled={busy} spellCheck={false} /></label>
      <label className="field"><span>Context window (tokens)</span>
        <input type="number" name="contextWindow" defaultValue={localModel?.context ?? 32768}
          required min={4096} max={1048576} disabled={busy} /></label>
    </> : ember ? <p>{saved ? "Ember is connected through your Ryoku Account." : "Ember comes with Ryoku Ember: chat, voice commands and the computer agent, no API keys, nothing to run on this computer. Sign in to your Ryoku Account in Ryoku Settings first."}</p>
    : keyless ? <p>{saved ? `Signed in to ${name}.` : `Sign in with your ${entry.subscription ?? name} plan. Ryoni calls it with ${name}'s own client, never through another app.`}</p>
    : <label className="field" key={provider + !!saved}><span>{name} API key</span>
      <input name="apiKey" type="password" autoComplete="off" spellCheck={false} required={!signInLabel} minLength={6} maxLength={8192}
        placeholder={saved ? "Enter a replacement key" : "Enter API key"} disabled={busy} /></label>}
    <div className="harness-actions">
      {signInLabel && <Button size="sm" disabled={busy || waiting} onClick={beginSignIn}>{signInLabel}</Button>}
      {ember && !saved && <Button type="submit" size="sm" disabled={busy}>Use my Ryoku Account</Button>}
      {ember && !saved && <Button size="sm" variant="ghost" onClick={() => void window.ryoni?.openDocumentLink(emberPlanPage)}>What Ryoku Ember gives you</Button>}
      {!keyless && !ember && <Button type="submit" size="sm" variant={signInLabel ? "ghost" : undefined} disabled={busy}>{local ? "Save" : saved ? "Replace key" : "Save key"}</Button>}
      {entry.signup && !saved && !ember && !local && mode !== "plan" && <Button size="sm" variant="ghost-muted" onClick={() => void window.ryoni?.openDocumentLink(entry.signup!)}>Get a key</Button>}
      {saved && <Button size="sm" variant="ghost-destructive" disabled={busy} onClick={() => setDeleting(true)}>Delete</Button>}
    </div>
    {deleting && <SettingsDialog open title={`Delete the ${name} key?`} description="This deletes the saved API key for good. It cannot be undone."
      close={() => setDeleting(false)} footer={<>
        <Button size="sm" variant="ghost-muted" onClick={() => setDeleting(false)}>Cancel</Button>
        <Button size="sm" variant="destructive" onClick={() => { setDeleting(false); void disconnect(); }}>Delete key</Button>
      </>}>{null}</SettingsDialog>}
    {waiting && <div className="ryoni-signin" role="status">
      {signin.userCode ? <p>Enter <strong className="ryoni-signin-code">{signin.userCode}</strong> on the page that opened. If it did not open, go to <code>{signin.url}</code></p>
        : <p>Finish signing in in your browser. If it did not open, copy this link: <code>{signin.url}</code></p>}
      {signin.needsCode && <label className="field"><span>Or paste the code the browser shows</span>
        <input value={code} onChange={event => setCode(event.target.value)} autoComplete="off" spellCheck={false} maxLength={4096}
          onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); void sendCode(); } }} /></label>}
      {signin.needsCode && <Button size="sm" disabled={code.trim().length < 4} onClick={() => void sendCode()}>Finish</Button>}
    </div>}
    {!ember && !keyless && <p>{local ? `Use an OpenAI-compatible server running on ${host} at localhost, 127.0.0.1 or [::1]. Match the context window configured on that server.`
      : `Ryoni saves the key in a private, unencrypted file under your account on ${host}.`}</p>}
    {notice && <p role="status">{notice}</p>}
  </form>;
}
