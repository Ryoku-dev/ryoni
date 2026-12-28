import { useEffect, useRef, useState } from "react";
import type { OmpModelRow } from "../../chat/chat-api";
import type { EngineCall } from "../../engine-api";
import { applyHarnesses, useHarnesses } from "../../harness/use-harnesses";

export const emberFirstWords = "Ryoku Ember will answer. It comes with your plan. You can choose another model below.";
export const emberFirstModel = { provider: "ember", id: "ember", name: "Ember" } as OmpModelRow;
const engineGone = "Ryoni's engine did not answer. Try again.";

/** Someone with a plan who never chose a model, and has none: Ember may stand in. Asking turns nothing on,
 * only `take` does, and it is for the press on Send. Nothing of this is stored. */
export function useEmberFirst(call: EngineCall, noChoice: boolean) {
  const { harnesses } = useHarnesses(call, noChoice);
  const ryoni = harnesses.find(row => row.id === "ryoni");
  const none = noChoice && !!ryoni?.installed && ryoni.enabled && !ryoni.models.length;
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(false);
    if (!none) return;
    let live = true, newest = 0;
    const ask = () => {
      const mine = ++newest;
      const say = (yes: boolean) => { if (live && mine === newest) setReady(yes); };
      void call({ op: "ember-offer" }).then(reply => say(reply?.emberOffer === "ready"), () => say(false));
    };
    ask();
    window.addEventListener("focus", ask); // they may have signed in meanwhile
    return () => { live = false; window.removeEventListener("focus", ask); };
  }, [call, none]);
  const taking = useRef(false);
  return {
    offered: none && ready,
    /** `on`: Ember is on, send now. `problem`: the sentence to show. Neither: send nothing. */
    async take(): Promise<{ on?: true; problem?: string }> {
      if (taking.current) return {};
      taking.current = true;
      try {
        const reply = await call({ op: "ember-offer", take: true });
        if (!reply) return { problem: engineGone };
        if (reply.emberProblem) return { problem: reply.emberProblem };
        if (reply.emberOffer !== "ready") { setReady(false); return {}; } // turned off meanwhile
        applyHarnesses(reply);
        return { on: true };
      } catch { return { problem: engineGone }; }
      finally { taking.current = false; }
    },
  };
}
