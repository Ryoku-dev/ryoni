import { useEffect, useState } from "react";
import type { OmpLiveState } from "../chat/chat-api";
import { compactLiveState } from "../chat/compact-detail";

/** Follows one bot conversation while it is on screen. */
export function useBotLive(threadId?: string) {
  const [wire, setWire] = useState<{ id: string; state: OmpLiveState }>();
  useEffect(() => {
    if (!threadId) return;
    let retry: number | undefined;
    const watch = () => window.ryoni?.watchOmpChat(threadId, state => {
      if (state && state.busy) { setWire({ id: threadId, state: compactLiveState(state) }); return; }
      setWire(undefined);
      stop?.();
      retry = window.setTimeout(() => { stop = watch(); }, 600);
    }, "bot");
    let stop = watch();
    return () => { stop?.(); window.clearTimeout(retry); };
  }, [threadId]);
  return wire && wire.id === threadId && wire.state.busy ? wire.state : undefined;
}
