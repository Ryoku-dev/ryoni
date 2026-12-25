import { useEffect, useState } from "react";

type Typeset = typeof import("./typeset");
let loaded: Typeset | undefined;

/** Loads formulas and diagrams on first use. Their source shows until then. */
export function useTypeset() {
  const [module, setModule] = useState(loaded);
  useEffect(() => {
    if (loaded) return;
    let active = true;
    void import("./typeset").then(value => { loaded = value; if (active) setModule(value); });
    return () => { active = false; };
  }, []);
  return module;
}
