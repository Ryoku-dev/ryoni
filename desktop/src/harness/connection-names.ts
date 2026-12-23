import { providerName } from "../model";
import { ryoniProviders } from "./harness-api";

/** Provider names for a row: the first two, then how many more. Never a raw id. */
export function connectionNames(ids: readonly string[]) {
  const names = [...new Set(ids.map(id => ryoniProviders[id] ?? providerName(id)).filter(Boolean))];
  return names.slice(0, 2).join(", ") + (names.length > 2 ? ` +${names.length - 2}` : "");
}
