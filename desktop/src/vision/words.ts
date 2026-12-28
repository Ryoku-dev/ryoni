import { providerName } from "../model";
import { modelLabel, paidEmptyNote } from "../harness/pool-api";
import { staysHere, type VisionCheck, type VisionMode } from "../vision-api";

export const modeNames: Record<VisionMode, string> = { drive: "Drive", background: "Background", guide: "Guide", dry: "Dry run" };
export const modeAbout: Record<VisionMode, string> = {
  drive: "Uses the mouse and keyboard. Touch the mouse to take over.",
  background: "Works in your apps while you keep the mouse.",
  guide: "Points and draws. You do the clicking.",
  dry: "Shows what it would do. Nothing is touched.",
};

export const partNames: Record<VisionCheck["parts"][number]["id"], string> = {
  screen: "See the screen", pointer: "Move the mouse", keyboard: "Type", controls: "Read buttons and fields", windows: "Switch windows",
  stop: "Stop from the screen", overlay: "Show Oni on screen", follow: "Follow your pointer", words: "Read words in pictures",
};

export function modelName(key?: string, automatic?: { provider: string; id: string } | null) {
  if (!key) return automatic ? modelLabel(automatic.provider, automatic.id) : "Automatic";
  const [provider, id] = key.split(/\/(.*)/s);
  return id ? modelLabel(provider, id) : key;
}

export const emberIsOff = "Ryoku Ember is off. Turn it on in Settings › Models, or choose another model for computer use in Ryoni Settings › Oni Vision.";

/** Why no task starts, in the words of its reason. */
export const offNote = (off: "ember" | "paid") => off === "paid" ? paidEmptyNote : emberIsOff;

const recipient = (id: string) => id === "ember" ? "Ryoku Ember" : id === "pool" ? "Ryoni Auto" : providerName(id);
const list = new Intl.ListFormat("en");

/** Who outside this computer these provider ids or "provider/model" keys reach, as words. "" for nobody. */
export const recipients = (keys: string[]) => list.format([...new Set(keys.filter(key => !staysHere(key)).map(key => recipient(key.split("/")[0])))]);
