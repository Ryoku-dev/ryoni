import { isRyokuPage, isRyokuTarget, nativePollMs, type RyokuNativeStatus } from "../../../../desktop/src/integrations/ryoku/ryoku-native-api";
import { installed, localCommand, openDesktopApp } from "../../commands";
import { OmpError } from "../../harness/omp/client";
import { ryokuColours, onRyokuColours } from "./ryoku-colours";
import { ryokuAgentAvailable } from "./ryoku-agent";

let here: { expires: number; value: Promise<boolean> } | undefined;
/** The one check for a Ryoku desktop. Everything Ryoku only exists where this answers yes. */
export function ryokuHere() {
  if (!here || here.expires <= Date.now()) here = { expires: Date.now() + 4000, value: installed("ryoku-shell") };
  return here.value;
}

let native: { expires: number; value: Promise<RyokuNativeStatus> } | undefined;
/** Drop the cached shell status, for a test that swapped the commands on PATH. */
export function forgetRyokuNative() { here = native = undefined; }
export async function ryokuNative(look = false): Promise<RyokuNativeStatus> {
  if (!native || native.expires <= Date.now()) native = { expires: Date.now() + 4000, value: Promise.all([
    ryokuHere(),
    localCommand("ryoport", ["version"]).then(value => /^v?\d+\.\d+(?:\.\d+)?[\w.-]*$/.test(value) ? value : undefined, () => undefined),
  ]).then(([shell, ryoport]) => ({ shell, ryoport })) };
  const status = await native.value;
  return status.shell && look ? { ...status, colours: await ryokuColours() } : status;
}

/** One watch on the desktop for every window that asks. */
export function createRyokuWatch(pollMs = nativePollMs) {
  const listeners = new Set<(status: RyokuNativeStatus) => void>();
  let latest: RyokuNativeStatus | undefined;
  let stop: (() => void) | undefined;
  function start() {
    let stopped = false;
    const refresh = async () => {
      const status = await ryokuNative(true);
      if (stopped || JSON.stringify(latest) === JSON.stringify(status)) return;
      latest = status;
      for (const receive of listeners) receive(status);
    };
    // The slow check also finds Ryoport coming or going, and a folder that was not there to watch.
    const timer = setInterval(() => void refresh(), pollMs).unref();
    const unwatch = onRyokuColours(() => void refresh());
    stop = () => { stopped = true; clearInterval(timer); unwatch(); };
    void refresh();
  }
  return (receive: (status: RyokuNativeStatus) => void) => {
    listeners.add(receive);
    if (latest) receive(latest);
    if (!stop) start();
    return () => {
      listeners.delete(receive);
      if (listeners.size) return;
      stop?.();
      stop = latest = undefined;
    };
  };
}

export const watchRyoku = createRyokuWatch();

export async function openRyokuSettings(page: unknown, row = false) {
  if (!isRyokuTarget(page) || !row && !isRyokuPage(page)) throw new OmpError("Choose a Ryoku Settings page.");
  if (!await ryokuHere()) throw new OmpError("Ryoku Settings is unavailable here.");
  if (page === "ryostore") { await openDesktopApp("ryostore-app", []); return; }
  // Hub open exits 0 with no session to show it in, so the chip looked dead. Say so up front.
  if (!await ryokuAgentAvailable()) throw new OmpError("Ryoku Settings needs a running Ryoku desktop session. Sign in to the desktop, then try again.");
  await localCommand("ryoku-shell", ["hub", "open", page]);
}

export async function openRyoport(name?: string) {
  await openDesktopApp("ryoport", name ? ["--select", `machine:${name}`] : ["--page", "machines"]);
}
