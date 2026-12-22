import { ArrowClockwiseIcon, ArrowSquareOutIcon, CircleNotchIcon, KeyIcon } from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CloudVoiceModel, CloudVoiceProvider } from "../../electron/cloud-voice.mjs";
import type { CloudVoiceCredential } from "../../electron/voice-credentials.mjs";
import { Button } from "../ui/button";
import { ChoiceSelect } from "../ui/choice-select";
import { SettingsDialog } from "../ui/settings-dialog";

export const cloudVoiceLabels: Record<CloudVoiceProvider, string> = { openai: "OpenAI", grok: "Grok Voice", openrouter: "OpenRouter", elevenlabs: "ElevenLabs" };

export function CloudVoiceSettings({ provider, model, selectModel, onReady }: {
  provider: CloudVoiceProvider; model?: string; selectModel: (model?: string) => void;
  onReady: (provider: CloudVoiceProvider, ready: boolean) => void;
}) {
  const [credential, setCredential] = useState<CloudVoiceCredential>();
  const [models, setModels] = useState<CloudVoiceModel[]>([]);
  const [modelError, setModelError] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState("");
  const password = useRef<HTMLInputElement>(null);
  const signIn = useRef<string>(undefined);
  const name = cloudVoiceLabels[provider];
  const refresh = useCallback(() => {
    setModelError(false);
    void window.ryoni?.voiceCloudModels(provider).then(setModels, () => setModelError(true));
  }, [provider]);
  useEffect(() => {
    let current = true;
    const bridge = window.ryoni;
    if (bridge) {
      void bridge.voiceCloudCredential(provider).then(value => {
        if (current) { setCredential(value); onReady(provider, value.available); }
      }, () => { if (current) setError("Could not check the speech API key."); });
      void bridge.voiceCloudModels(provider).then(value => { if (current) setModels(value); }, () => { if (current) setModelError(true); });
    }
    return () => { current = false; };
  }, [onReady, provider]);
  useEffect(() => () => {
    if (signIn.current) void window.ryoni?.voiceCancel(signIn.current).catch(() => undefined);
    signIn.current = undefined;
  }, []);

  async function save(key: string | null, persist: boolean) {
    if (!window.ryoni || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await window.ryoni.voiceCloudKey(provider, key, persist);
      setCredential(result);
      onReady(provider, result.available);
      setEditing(false);
    } catch (error) {
      setError(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, "") : "Could not update the speech API key.");
    } finally { setBusy(false); }
  }

  async function openRouterSignIn() {
    const bridge = window.ryoni;
    if (!bridge || signIn.current || !credential) return;
    const id = crypto.randomUUID();
    signIn.current = id;
    setSigningIn(true);
    setError("");
    try {
      const result = await bridge.voiceOpenRouterSignIn(id, credential.canPersist);
      if (signIn.current !== id || !result) return;
      setCredential(result);
      onReady("openrouter", result.available);
    } catch (error) {
      if (signIn.current === id) setError(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, "") : "Could not sign in to OpenRouter.");
    } finally {
      if (signIn.current === id) { signIn.current = undefined; setSigningIn(false); }
    }
  }

  return <>
    <div className="field settings-row">
      <span>{name} API key<small>{credential?.storage === "encrypted" ? "Stored with system encryption." : credential?.storage === "session" ? "Available until Ryoni quits." : "Add a dedicated speech API key."}</small></span>
      <div className="row-actions">
        {credential?.available && <Button size="sm" variant="ghost-muted" disabled={busy || editing || signingIn} onClick={() => setDeleting(true)}>Delete</Button>}
        <Button size="sm" variant="outline" aria-expanded={editing} disabled={!credential || busy || signingIn} onClick={() => setEditing(value => !value)}><KeyIcon /> {credential?.available ? "Replace key" : "Add key"}</Button>
      </div>
    </div>
    {deleting && <SettingsDialog open title={`Delete the ${name} API key?`} description="This deletes the saved speech key for good. It cannot be undone."
      close={() => setDeleting(false)} footer={<>
        <Button size="sm" variant="ghost-muted" onClick={() => setDeleting(false)}>Cancel</Button>
        <Button size="sm" variant="destructive" disabled={busy} onClick={() => { setDeleting(false); void save(null, false); }}>Delete key</Button>
      </>}>{null}</SettingsDialog>}
    {editing && <div className="field settings-row voice-cloud-key">
      <label><span>Speech API key<small>{credential?.canPersist ? "Save with system encryption or use it for this session." : "System encryption is unavailable. This key will expire when Ryoni quits."}</small></span>
        <input ref={password} autoFocus type="password" aria-label={`${name} speech API key`} autoComplete="off" spellCheck={false} maxLength={4096} onKeyDown={event => {
          if (event.key === "Enter") { event.preventDefault(); void save(password.current?.value ?? "", !!credential?.canPersist); }
        }} />
      </label>
      <div className="row-actions">
        <Button size="sm" variant="ghost-muted" disabled={busy} onClick={() => setEditing(false)}>Cancel</Button>
        <Button size="sm" variant={credential?.canPersist ? "outline" : "default"} disabled={busy} onClick={() => void save(password.current?.value ?? "", false)}>Use for session</Button>
        {credential?.canPersist && <Button size="sm" disabled={busy} onClick={() => void save(password.current?.value ?? "", true)}>Save key</Button>}
      </div>
    </div>}
    {provider === "openrouter" && <div className="field settings-row">
      <span>OpenRouter sign-in<small>{signingIn ? "Complete authorization in your browser." : credential?.canPersist ? "Create a speech key with your OpenRouter account." : "Sign in to use a key until Ryoni quits."}</small></span>
      {signingIn ? <div className="row-actions"><CircleNotchIcon className="voice-spinner" size={14} aria-label="Waiting for sign-in" />
        <Button size="sm" variant="ghost-muted" onClick={() => {
          const id = signIn.current;
          signIn.current = undefined;
          setSigningIn(false);
          if (id) void window.ryoni?.voiceCancel(id).catch(() => undefined);
        }}>Cancel</Button></div> : <Button size="sm" variant="outline" disabled={!credential || editing || busy} onClick={() => void openRouterSignIn()}><ArrowSquareOutIcon /> Sign in with OpenRouter</Button>}
    </div>}
    <div className="field settings-row">
      <span>Speech model<small>{provider === "openrouter" ? "Only routes that advertise zero data retention are listed." : undefined}</small></span>
      <div className="row-actions voice-cloud-model-control">
        <ChoiceSelect aria-label="Cloud speech model" value={model ?? "default"} onValueChange={id => selectModel(id === "default" ? undefined : id)}>
          <option value="default">Provider default</option>
          {model && !models.some(row => row.id === model) && <option value={model}>{model}</option>}
          {models.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </ChoiceSelect>
        {modelError && <Button size="icon-sm" variant="outline" title="Reload speech models" aria-label="Reload speech models" onClick={refresh}><ArrowClockwiseIcon /></Button>}
      </div>
    </div>
    {(error || modelError) && <p className="field settings-row voice-settings-message" role="alert">{error || "Could not load the speech model list."}</p>}
  </>;
}
