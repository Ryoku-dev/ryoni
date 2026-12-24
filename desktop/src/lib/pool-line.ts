/** `until` writes a time left as 45s, 12m or 3h. */
export const timeLeft = (at: number, now = Date.now()) => {
  const s = Math.max(1, Math.round((at - now) / 1000));
  return s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`;
};

// A provider's own error runs to 300 characters. The row names the cause in a few words; the card keeps the rest.
const causes: [RegExp, string][] = [
  [/trial key|per month|\/\s*month|monthly/i, "trial key limit reached"],
  [/rate.?limit|(?:usage|request|free|hourly|daily).{0,12}limit|too many requests|\b429\b/i, "rate limit reached"],
  [/quota|credit|billing|insufficient|\b402\b/i, "out of credit"],
];

export function poolMemberLine(name: string, member: { state: string; until?: number; reason?: string }) {
  if (member.state === "rejected") return `${name} refused its key`;
  // "Sign up, no credit card required" is an offer, not an empty balance.
  const reason = member.reason?.replace(/\bno (?:credit|payment) card\b/gi, "") ?? "";
  const cause = causes.find(([pattern]) => pattern.test(reason))?.[1] ?? "busy";
  return `${name} rests: ${cause}${member.until ? ` · back in ${timeLeft(member.until)}` : ""}`;
}
