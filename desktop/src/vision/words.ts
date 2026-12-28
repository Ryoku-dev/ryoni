import { providerName } from "../model";
import { freeEmptyNote, modelLabel, paidEmptyNote, poolModelOf, poolModels } from "../harness/pool-api";
import { staysHere, type VisionCheck, type VisionMode, type VisionReply } from "../vision-api";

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
export const offNote = (off: "ember" | "paid" | "free") => off === "ember" ? emberIsOff : off === "paid" ? paidEmptyNote : freeEmptyNote;

const list = new Intl.ListFormat("en");
const either = new Intl.ListFormat("en", { type: "disjunction" });
type Vision = NonNullable<VisionReply["vision"]>;
const TEXT = "text of the app Oni works in and the titles of your open windows";

/** What a key is called when the engine names no provider inside it. */
const nameOf = (vision: Vision, key: string) => {
  // "pool.openai": the provider inside the pool, off or not
  if (key.startsWith("pool.")) return providerName(key.slice(5));
  const [provider, model] = key.split("/");
  if (provider !== "pool") return provider === "ember" ? "Ryoku Ember" : providerName(provider);
  if (model === "free" || model === "auto" || model === "paid") return poolModels[model].name;
  const [chosen, id] = vision.settings.model.split(/\/(.*)/s);
  return poolModels[poolModelOf(chosen, id ?? "") ?? "auto"].name;
};

/** Who these keys reach, in the order they are asked; one the engine said nothing about gets pictures */
const readers = (vision: Vision, keys: string[]) => keys.filter(key => !staysHere(key)).flatMap((key): { name: string; picture: boolean; asks?: true }[] => {
  const known = (vision.models.readers ?? []).filter(reader => key.includes("/") ? reader.key === key : reader.key.split("/")[0] === key || reader.id === key);
  return known.length ? known.map(reader => ({ name: reader.name ?? nameOf(vision, key), picture: reader.picture, asks: reader.asks })) : [{ name: nameOf(vision, key), picture: true }];
});

/** Who outside this computer these provider ids or "provider/model" keys reach, as words. "" for nobody. */
export const recipients = (vision: Vision, keys: string[]) => list.format(new Set(keys.filter(key => !staysHere(key))
  .flatMap(key => key.includes("/") ? readers(vision, [key]).map(reader => reader.name) : nameOf(vision, key))));

/** The names these keys reach, split by picture; with `now` one still waiting for a yes counts as text */
const reach = (vision: Vision, keys: string[], now: boolean) => {
  const asked = readers(vision, keys), all = [...new Set(asked.map(reader => reader.name))];
  const seen = new Set(asked.filter(reader => reader.picture && !(now && reader.asks)).map(reader => reader.name));
  return { words: all.filter(name => !seen.has(name)), pictures: all.filter(name => seen.has(name)), first: seen.has(all[0]) };
};

const noPicture = (who: string[]) => `${list.format(who)} ${who.length > 1 ? "get" : "gets"} no picture, only the ${TEXT}.`;

/** Paid providers that get the text already and pictures only after a yes. "" when something else is new too. */
export const picturesWait = (vision: Vision) => {
  const keys = vision.newRecipients;
  return keys.length && keys.every(key => key.startsWith("pool.")) ? `${recipients(vision, keys)} ${keys.length > 1 ? "get" : "gets"} no pictures of your screen until you allow it.` : "";
};

/** The ask box: where the screen goes while Oni works, and what the ones that see no picture get instead. */
export const screenGoes = (vision: Vision) => {
  const { words, pictures, first } = reach(vision, vision.models.route, true);
  if (!words.length) return pictures.length ? `Your screen goes to ${list.format(pictures)} while Oni works.` : "Your screen stays on this computer.";
  if (first) return `Your screen goes to ${list.format(pictures)} while Oni works. ${noPicture(words)}`;
  const over = pictures.length ? ` If ${either.format(pictures)} takes over, it gets your screen.` : "";
  return `The ${TEXT} go to ${list.format(words)}. ${words.length > 1 ? "They get" : "It gets"} no picture, so Oni can miss what is only drawn.${over}`;
};

/** The welcome line and the new-reader line: the same truth while Oni works. */
export const worksGoes = (vision: Vision, keys: string[]) => {
  const { words, pictures } = reach(vision, keys, false);
  if (!words.length) return `While Oni works, pictures of your screen and the text of the app in use go to ${list.format(pictures)}.`;
  const first = pictures.length ? `While Oni works, pictures of your screen and the text of the app in use go to ${list.format(pictures)}. ` : "";
  return `${first}${noPicture(words)}`;
};

/** The settings row: who the pictures go to, and who gets only words. */
export const screenHelp = (vision: Vision) => {
  const { words, pictures } = reach(vision, vision.models.route, true);
  if (!pictures.length) return words.length ? noPicture(words) : "Stay on this computer.";
  return `Go to ${list.format(pictures)} while Oni works, with the text of the app in use.${words.length ? ` ${noPicture(words)}` : ""}`;
};
