import { useEffect, useState } from "react";
import type { EngineCall } from "../engine-api";
import { providerName } from "../model";
import type { UsageAllowance, UsageOverview } from "../usage-api";
import { SettingsGroup } from "../ui/settings-group";
import { Quota } from "./usage-dashboard";
import { LivePoolFlow } from "./model-pool";
import "./usage-dashboard.css";

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const money = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 2 });

/** What the plan and pool have left, and what the last days cost. Ember is never priced in dollars. */
export function UsageSummary({ overview, allowances }: { overview?: UsageOverview; allowances?: UsageAllowance[] }) {
  return <>
    <h2 className="settings-subtitle">Allowances</h2>
    {allowances?.length === 0
      // Nothing to list is a sentence, not a card with an empty row in it.
      ? <p className="usage-none" data-setting="usage-allowance">Connected providers have not reported what is left of a plan or pool.</p>
      : <SettingsGroup>
        <div className="field settings-row" data-setting="usage-allowance">
          {allowances ? <ul className="usage-quotas">{allowances.map((item, index) =>
            <Quota key={`${item.provider}-${item.label}-${item.account}-${index}`} allowance={item} />)}</ul>
            : <span>Loading allowances…<small>Asking each connected provider.</small></span>}
        </div>
      </SettingsGroup>}
    <h2 className="settings-subtitle">Spend</h2>
    <SettingsGroup>
      <div className="field settings-row" data-setting="usage-spend"><span>{overview ? `Last ${overview.days} days` : "Loading usage…"}
        {overview && <small>{compact.format(overview.totals.tokens)} tokens, {compact.format(overview.totals.calls)} model calls, about {money.format(overview.totals.cost)}. Free lanes cost nothing.</small>}</span></div>
      {overview?.providers.slice(0, 6).map(({ provider, totals }) => <div className="field settings-row" key={provider}>
        <span>{providerName(provider)}<small>{compact.format(totals.tokens)} tokens</small></span>
        <span>{provider === "ember" ? "Included" : totals.cost > 0 && totals.cost < .01 ? "< $0.01" : money.format(totals.cost)}</span></div>)}
    </SettingsGroup>
  </>;
}

export function UsageSettings({ call }: { call: EngineCall }) {
  const [overview, setOverview] = useState<UsageOverview>();
  const [allowances, setAllowances] = useState<UsageAllowance[]>();
  useEffect(() => {
    let live = true;
    void call({ op: "usage-overview" }).then(reply => { if (live && reply?.usageOverview) setOverview(reply.usageOverview); }, () => undefined);
    void call({ op: "usage-allowance" }).then(reply => { if (live) setAllowances(Array.isArray(reply?.usageAllowances) ? reply.usageAllowances : []); }, () => { if (live) setAllowances([]); });
    return () => { live = false; };
  }, [call]);
  return <>
    <h2 className="settings-subtitle">Providers</h2>
    <LivePoolFlow call={call} />
    <UsageSummary overview={overview} allowances={allowances} />
  </>;
}
