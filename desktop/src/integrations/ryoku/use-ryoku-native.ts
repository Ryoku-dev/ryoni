import { createContext, useContext, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { followsDesktop, nativePollMs, type RyokuNativeStatus, type RyokuPreferences } from "./ryoku-native-api";
import "./ryoku-native.css";

export const RyokuHost = createContext<{ status?: RyokuNativeStatus; machines: boolean }>({ machines: false });
export const useRyokuHost = () => useContext(RyokuHost);

const systemDark = () => matchMedia("(prefers-color-scheme: dark)");
const onSystem = (changed: () => void) => { const query = systemDark(); query.addEventListener("change", changed); return () => query.removeEventListener("change", changed); };

/** Light or dark and the colours: the desktop's on Ryoku, else the person's pick or the system's. */
export function useRyokuNative(preferences: RyokuPreferences | undefined, theme: "light" | "dark" | "system") {
  const system = useSyncExternalStore(onSystem, () => systemDark().matches);
  const [status, setStatus] = useState<RyokuNativeStatus>();
  const [ready, setReady] = useState(false);
  const follow = followsDesktop(preferences);
  useEffect(() => {
    let canceled = false;
    let pending = false;
    let streaming = false;
    let timer: number | undefined;
    function update(next?: RyokuNativeStatus) {
      if (!canceled) {
        setStatus(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
        setReady(true);
      }
    }
    async function refresh() {
      if (pending || streaming || document.hidden) return;
      pending = true;
      try {
        const result = await window.ryoni?.engine({ op: "ryoku-native", look: follow });
        if (!streaming) update(result?.ryokuNative);
      } catch { if (!streaming) update(undefined); }
      finally { pending = false; }
    }
    const fallback = () => {
      if (canceled || timer !== undefined) return;
      void refresh();
      timer = window.setInterval(() => void refresh(), nativePollMs);
    };
    fallback();
    const unwatch = follow ? window.ryoni?.watchRyokuLook?.(next => {
      if (canceled) return;
      streaming = !!next;
      if (!next) { fallback(); return; }
      window.clearInterval(timer);
      timer = undefined;
      update(next);
    }) : undefined;
    document.addEventListener("visibilitychange", refresh);
    return () => { canceled = true; unwatch?.(); window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [follow]);

  const colours = follow && status?.shell ? status.colours : undefined;
  const dark = colours?.dark ?? (theme === "system" ? system : theme === "dark");
  useLayoutEffect(() => { document.documentElement.classList.toggle("dark", dark); }, [dark]);
  const { surface, accent, reduceMotion } = colours ?? {};
  useLayoutEffect(() => {
    const root = document.documentElement;
    // The engine may be on another computer, so only plain colours get into the page's style.
    if (![surface, accent].every(colour => /^#[0-9a-f]{6}$/.test(colour ?? ""))) return;
    root.dataset.ryokuColours = "";
    root.style.setProperty("--ryoku-surface", surface!);
    root.style.setProperty("--ryoku-accent", accent!);
    return () => {
      delete root.dataset.ryokuColours;
      root.style.removeProperty("--ryoku-surface");
      root.style.removeProperty("--ryoku-accent");
    };
  }, [surface, accent]);
  useLayoutEffect(() => {
    if (!reduceMotion) return;
    document.documentElement.dataset.ryokuReducedMotion = "true";
    return () => { delete document.documentElement.dataset.ryokuReducedMotion; };
  }, [reduceMotion]);
  return { status, ready, machines: !!(preferences?.machines && status?.shell && status.ryoport) };
}

let liveCheck: { expires: number; value: Promise<boolean> } | undefined;
/** Whether a desktop session answers, asked once for every chip in the chat. */
export function useRyokuLive() {
  const [live, setLive] = useState<boolean>();
  useEffect(() => {
    let canceled = false;
    if (!liveCheck || liveCheck.expires <= Date.now()) {
      liveCheck = { expires: Date.now() + 4000, value: Promise.resolve(window.ryoni?.engine({ op: "ryoku-agent-info" }))
        .then(reply => reply?.ryokuAgentInfo?.manifest.live === true, () => false) };
    }
    void liveCheck.value.then(value => { if (!canceled) setLive(value); });
    return () => { canceled = true; };
  }, []);
  return live;
}
