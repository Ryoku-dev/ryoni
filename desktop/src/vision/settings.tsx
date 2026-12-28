import { useCallback, useEffect, useRef, useState } from "react";
import type { EngineCall } from "../engine-api";
import type { VisionCheck } from "../vision-api";
import { said } from "../components/computer-task";
import { Button } from "../ui/button";
import { SettingsSkeleton } from "../ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";
import { General } from "./settings-general";
import { Look } from "./settings-look";
import { Memory } from "./settings-memory";
import { ask, Problem, type Page, type Vision } from "./settings-parts";
import { Safety } from "./settings-safety";
import "./settings.css";

export type VisionView = "general" | "look" | "safety" | "memory";
const views: Record<Exclude<VisionView, "general">, string> = {
  look: "demo show mascot pointer size speed trail glow labels idle follow draw see-drawings see-oni",
  safety: "press countdown tolerance private managers recipients",
  memory: "remember notes history intro",
};
/** The tab a searched row sits in. */
export const visionViewOf = (row: string): VisionView =>
  (Object.keys(views) as (keyof typeof views)[]).find(view => views[view].split(" ").includes(row.replace("vision-", ""))) ?? "general";

function useVision() {
  const [vision, setVision] = useState<Vision>();
  const [failed, setFailed] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const saved = useRef<Vision>(undefined), queue = useRef(Promise.resolve()), waiting = useRef(0);

  const load = useCallback(async () => {
    setFailed("");
    try {
      const reply = (await ask({ op: "vision-settings" })).vision;
      if (!reply) throw new Error("Update the Ryoni engine to use Oni Vision.");
      saved.current = reply;
      setVision(reply);
    } catch (cause) { setFailed(said(cause, "Could not read Oni Vision’s settings.")); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  // Shown at once and saved in turn. When the last one is back the page shows what the engine holds, so a refused control returns.
  const save = useCallback<Page["save"]>((patch, row) => {
    setVision(now => now && { ...now, settings: { ...now.settings, ...patch } });
    setErrors(now => ({ ...now, [row]: "" }));
    waiting.current++;
    const done = queue.current.then(async () => {
      try {
        const reply = (await ask({ op: "vision-settings-set", patch })).vision;
        if (!reply) throw new Error();
        saved.current = reply;
        return true;
      } catch (cause) {
        setErrors(now => ({ ...now, [row]: said(cause, "Could not save this. Try again.") }));
        return false;
      } finally {
        if (!--waiting.current) setVision(saved.current);
      }
    });
    queue.current = done.then(() => {});
    return done;
  }, []);
  return { vision, failed, errors, save, load };
}

function useCheck() {
  const [check, setCheck] = useState<VisionCheck>();
  const [checking, setChecking] = useState(true);
  const [problem, setProblem] = useState("");
  const run = useCallback(async () => {
    setChecking(true);
    setProblem("");
    try {
      const reply = (await ask({ op: "vision-check" })).visionCheck;
      if (!reply) throw new Error();
      setCheck(reply);
    } catch (cause) { setProblem(said(cause, "Could not check this computer.")); }
    finally { setChecking(false); }
  }, []);
  useEffect(() => { void run(); }, [run]);
  return { check, checking, problem, run };
}

export function VisionSettingsPage({ call, navigate, view, onView }: {
  call: EngineCall;
  /** Opens another Settings page. */
  navigate: (page: string) => void;
  /** AppSettings owns the tab, so a row search can bring the row on screen. */
  view: VisionView; onView: (view: VisionView) => void;
}) {
  const { vision, failed, errors, save, load } = useVision();
  const checked = useCheck();
  if (failed) return <div className="vision-load"><Problem>{failed}</Problem><Button size="sm" variant="secondary" onClick={() => void load()}>Try again</Button></div>;
  if (!vision) return <SettingsSkeleton />;
  const page: Page = { vision, settings: vision.settings, errors, save, check: checked.check };
  return <Tabs value={view} onValueChange={value => onView(value as VisionView)} className="vision-settings">
    <TabsList className="settings-subtabs" aria-label="Oni Vision settings">
      <TabsTrigger value="general">General</TabsTrigger>
      <TabsTrigger value="look">Look</TabsTrigger>
      <TabsTrigger value="safety">Safety and privacy</TabsTrigger>
      <TabsTrigger value="memory">Memory</TabsTrigger>
    </TabsList>
    <TabsContent value="general" className="settings-fields"><General page={page} call={call} navigate={navigate} checked={checked} /></TabsContent>
    <TabsContent value="look" className="settings-fields"><Look page={page} /></TabsContent>
    <TabsContent value="safety" className="settings-fields"><Safety page={page} /></TabsContent>
    <TabsContent value="memory" className="settings-fields"><Memory page={page} /></TabsContent>
  </Tabs>;
}
