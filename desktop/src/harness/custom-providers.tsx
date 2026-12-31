import { ArrowsClockwiseIcon } from "@phosphor-icons/react";
import { useState, type FormEvent } from "react";
import type { EngineCall } from "../engine-api";
import { Button } from "../ui/button";
import { SettingsDialog } from "../ui/settings-dialog";
import type { CatalogEntry, HarnessRequest, HarnessStatus } from "./harness-api";
import "./harness-settings.css";

const empty = { name: "", baseUrl: "", apiKey: "", models: "", contextWindow: "32768", image: false };
// the engine reserves the custom. prefix; the slug only has to be stable and readable
const slug = (name: string, baseUrl: string) => {
  let base = name;
  try { if (!base) base = new URL(baseUrl).hostname; } catch { /* the engine validates the URL */ }
  return "custom." + (base.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+/, "").slice(0, 57) || "server");
};

/** Settings › Models › Custom server: any OpenAI-compatible endpoint, with its models fetched live. */
export function CustomProviders({ entries, row, busy, change, call, refresh }: {
  entries: CatalogEntry[]; row: HarnessStatus; busy: boolean;
  change: (action: Extract<HarnessRequest, { id: "ryoni" }>) => Promise<boolean>;
  call: EngineCall; refresh: () => void;
}) {
  const saved = entries.filter(entry => entry.custom);
  const [form, setForm] = useState(empty);
  const [editing, setEditing] = useState<string>();
  const [notice, setNotice] = useState("");
  const [fetching, setFetching] = useState(false);
  const [deleting, setDeleting] = useState<CatalogEntry>();
  const [host] = useState(() => window.ryoni?.currentEnvironment() ? "the SSH host" : "this computer");
  const set = (key: Exclude<keyof typeof empty, "image">) => (event: { target: { value: string } }) => setForm(value => ({ ...value, [key]: event.target.value }));

  async function fetchModels() {
    if (fetching || busy || !form.baseUrl.trim()) return;
    setFetching(true);
    setNotice("");
    try {
      const reply = await call({ op: "harness-fetch-models", id: "ryoni", baseUrl: form.baseUrl.trim(), apiKey: form.apiKey.trim() || undefined });
      const ids = reply?.fetchedModels ?? [];
      setForm(value => ({ ...value, models: ids.join(", ") }));
      setNotice(`Fetched ${ids.length} model${ids.length === 1 ? "" : "s"} from the server. Edit the list to keep the ones you want.`);
    } catch (error) { setNotice(error instanceof Error ? error.message : "Could not fetch models. Type the model IDs instead."); }
    setFetching(false);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setNotice("");
    const provider = editing ?? slug(form.name, form.baseUrl);
    const ok = await change({ op: "harness-connect", id: "ryoni", provider, name: form.name.trim() || undefined,
      baseUrl: form.baseUrl.trim(), apiKey: form.apiKey.trim() || undefined,
      models: form.models.split(",").map(id => id.trim()).filter(Boolean), contextWindow: Number(form.contextWindow), image: form.image });
    if (ok) {
      setNotice(`${form.name.trim() || "The provider"} is saved. Pick its models in any chat.`);
      setForm(empty);
      setEditing(undefined);
      refresh();
    }
  }

  function edit(entry: CatalogEntry) {
    const models = row.models.filter(model => model.provider === entry.id);
    setEditing(entry.id);
    setNotice("");
    setForm({ name: entry.name, baseUrl: entry.baseUrl ?? "", apiKey: "",
      models: models.map(model => model.id).join(", "), contextWindow: String(models[0]?.context ?? 32768), image: !!models[0]?.image });
  }

  async function remove(entry: CatalogEntry) {
    setNotice("");
    setDeleting(undefined);
    if (await change({ op: "harness-disconnect", id: "ryoni", provider: entry.id })) {
      if (editing === entry.id) { setEditing(undefined); setForm(empty); }
      setNotice(`${entry.name} deleted.`);
      refresh();
    }
  }

  return <div className="custom-providers">
    {saved.length > 0 && <ul className="custom-list" aria-label="Custom providers">
      {saved.map(entry => <li key={entry.id}>
        <span className="pool-initial" aria-hidden="true">{entry.name.slice(0, 1)}</span>
        <span className="custom-list-text"><strong>{entry.name}</strong>
          <small>{entry.baseUrl} · {entry.models} model{entry.models === 1 ? "" : "s"}</small></span>
        <Button size="xs" variant="ghost-muted" disabled={busy} onClick={() => edit(entry)}>Edit</Button>
        <Button size="xs" variant="ghost-destructive" disabled={busy} onClick={() => setDeleting(entry)}>Delete</Button>
      </li>)}
    </ul>}
    {deleting && <SettingsDialog open title={`Delete ${deleting.name}?`} description="This deletes the provider, its saved key and its models for good. It cannot be undone."
      close={() => setDeleting(undefined)} footer={<>
        <Button size="sm" variant="ghost-muted" onClick={() => setDeleting(undefined)}>Cancel</Button>
        <Button size="sm" variant="destructive" disabled={busy} onClick={() => void remove(deleting)}>Delete provider</Button>
      </>}>{null}</SettingsDialog>}
    <form className="ryoni-connections" aria-label={editing ? "Edit custom provider" : "Add a custom server"} onSubmit={save}>
      <label className="field"><span>Name</span>
        <input value={form.name} onChange={set("name")} maxLength={80} placeholder="My server" disabled={busy} spellCheck={false} /></label>
      <label className="field"><span>Base URL</span>
        <input type="url" required value={form.baseUrl} onChange={set("baseUrl")} maxLength={2048}
          placeholder="https://api.example.com/v1" disabled={busy} spellCheck={false} /></label>
      <label className="field"><span>API key (optional)</span>
        <input type="password" value={form.apiKey} onChange={set("apiKey")} maxLength={8192} autoComplete="off" spellCheck={false}
          placeholder={editing ? "Keeps the saved key, or enter a new one" : "Leave empty if the server needs no key"} disabled={busy} /></label>
      <label className="field"><span>Model IDs</span>
        <input required value={form.models} onChange={set("models")} placeholder="model-a, model-b" disabled={busy} spellCheck={false} /></label>
      <label className="field"><span>Context window (tokens)</span>
        <input type="number" required min={4096} max={1048576} value={form.contextWindow} onChange={set("contextWindow")} disabled={busy} /></label>
      <label className="custom-image"><input type="checkbox" checked={form.image} disabled={busy}
        onChange={event => { const image = event.target.checked; setForm(value => ({ ...value, image })); }} /> These models can see pictures</label>
      <div className="harness-actions">
        <Button size="sm" variant="ghost" disabled={busy || fetching || !form.baseUrl.trim()} onClick={() => void fetchModels()}>
          <ArrowsClockwiseIcon /> {fetching ? "Fetching…" : "Fetch models"}</Button>
        <Button type="submit" size="sm" disabled={busy}>{editing ? "Save changes" : "Add provider"}</Button>
        {editing && <Button size="sm" variant="ghost-muted" disabled={busy} onClick={() => { setEditing(undefined); setForm(empty); setNotice(""); }}>Cancel</Button>}
      </div>
      <p>Ryoni calls this endpoint with the OpenAI chat API. Fetch models asks its /models route and fills the list; you can also type IDs.
        Any key is saved in a private, unencrypted file under your account on {host}.</p>
      {notice && <p role="status">{notice}</p>}
    </form>
  </div>;
}
