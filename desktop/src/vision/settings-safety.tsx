import { useEffect, useState } from "react";
import type { VisionPress, VisionSettings } from "../vision-api";
import { said } from "../components/computer-task";
import { Button } from "../ui/button";
import { ChoiceSelect } from "../ui/choice-select";
import { Overlay } from "../ui/overlay";
import { SettingsGroup } from "../ui/settings-group";
import { ask, Choices, Row, Toggle, type Page } from "./settings-parts";
import { offNote, recipients } from "./words";

export type App = { id: string; name: string };

/** The apps that can be picked here. Undefined while they are being listed. */
export function useApps() {
  const [apps, setApps] = useState<App[]>();
  const [problem, setProblem] = useState("");
  useEffect(() => {
    void ask({ op: "vision-apps" }).then(reply => setApps(reply.visionApps ?? []),
      cause => { setApps([]); setProblem(said(cause, "Could not list the apps.")); });
  }, []);
  return { apps, problem };
}

const press: [VisionPress, string, string][] = [
  ["owner", "You press it", "Oni prepares everything and points. You press the button that sends, pays, posts, deletes or signs in."],
  ["ask", "Oni asks, then presses", "It shows you the button and waits for your yes."],
  ["auto", "Oni presses Send and Save itself", "It still asks before paying, deleting and signing in."],
];
const tolerances: [VisionSettings["tolerance"], string, string][] = [
  ["sensitive", "Sensitive", "The smallest move takes over."],
  ["standard", "Standard", "A short move takes over."],
  ["assistive", "Assistive", "For gamepads, head trackers and shaky hands: drift is ignored."],
];

function Sight({ page }: { page: Page }) {
  const { settings, errors, save } = page;
  const { apps, problem } = useApps();
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState("");
  const name = apps?.find(app => app.id === settings.privateApp)?.name ?? settings.privateApp;
  const found = apps?.filter(app => app.name.toLowerCase().includes(query.trim().toLowerCase()));
  const open = () => { setQuery(""); setPicking(true); };
  return <>
    <Choices<"screen" | "app"> id="vision-private" label="What Oni sees" value={settings.privateApp ? "app" : "screen"} error={errors["vision-private"]}
      change={value => value === "app" ? open() : void save({ privateApp: "" }, "vision-private")}
      options={[["screen", "Whole screen", "Every window on the display you are using."],
        ["app", settings.privateApp ? `Only ${name}` : "One app", "Only that app is in the pictures. Oni reads and acts nowhere else."]]}>
      {settings.privateApp && <div className="settings-row vision-choice-more">
        <Button type="button" size="sm" variant="secondary" onClick={open}>Choose another app</Button></div>}
    </Choices>
    <Overlay aboveSettings title="Choose the app Oni may see" open={picking} close={() => setPicking(false)}>
      <div className="vision-apps">
        <input type="search" data-initial-focus aria-label="Search apps" placeholder="Search apps" value={query} onChange={event => setQuery(event.target.value)} />
        {!found ? <p role="status">Looking for apps…</p> : !found.length && <p role="status">{problem || (query ? "No app matches." : "No apps were found.")}</p>}
        <ul>{found?.map(app => <li key={app.id}><button type="button" aria-pressed={app.id === settings.privateApp}
          onClick={() => { setPicking(false); void save({ privateApp: app.id }, "vision-private"); }}>{app.name}</button></li>)}</ul>
      </div>
    </Overlay>
  </>;
}

function Recipients({ page }: { page: Page }) {
  const { settings, errors, save, vision } = page;
  const route = vision.models.route, names = recipients(route), added = recipients(vision.newRecipients);
  return <SettingsGroup>
    <Row id="vision-recipients" error={errors["vision-recipients"]} label="Pictures of your screen"
      help={vision.models.off ? offNote(vision.models.off) : !route.length ? "No model is connected, so nothing is sent." : names ? `Go to ${names} while Oni works, with the text of the app in use.` : "Stay on this computer."}>
      <Button type="button" size="sm" variant="outline" disabled={!settings.agreed.length}
        onClick={() => void save({ agreed: [] }, "vision-recipients")}>Ask me again</Button>
    </Row>
    <div className="settings-row vision-note">
      {added && <p data-tone="attention">New since you agreed: {added}. Oni asks before it sends anything there.</p>}
      <p>{settings.agreed.length ? `You agreed to ${recipients(settings.agreed) || "a model on this computer"}.` : "You have not been asked yet. Oni asks before the first task."}</p>
    </div>
  </SettingsGroup>;
}

export function Safety({ page }: { page: Page }) {
  const { settings, errors, save } = page;
  const waits = [0, 10, 30, 60];
  if (!waits.includes(settings.countdown)) waits.push(settings.countdown);
  return <>
    <h2 className="settings-subtitle">The last press</h2>
    <Choices<VisionPress> id="vision-press" label="The last press" value={settings.press} error={errors["vision-press"]}
      change={next => void save({ press: next }, "vision-press")} options={press}>
      <div className="settings-row vision-note"><p>You always type passwords and card numbers yourself.</p></div>
    </Choices>
    <SettingsGroup>
      <Row id="vision-countdown" label="When you do not answer" help="What a yes or no question does while you are away." error={errors["vision-countdown"]}>
        <ChoiceSelect aria-label="When you do not answer" value={settings.countdown} onValueChange={value => void save({ countdown: Number(value) }, "vision-countdown")}>
          {waits.map(seconds => <option key={seconds} value={seconds}>{seconds ? `No after ${seconds} seconds` : "Wait for me"}</option>)}
        </ChoiceSelect>
      </Row>
    </SettingsGroup>

    <h2 className="settings-subtitle">When you touch the mouse</h2>
    <Choices<VisionSettings["tolerance"]> id="vision-tolerance" label="When you touch the mouse" value={settings.tolerance} error={errors["vision-tolerance"]}
      change={tolerance => void save({ tolerance }, "vision-tolerance")} options={tolerances} />

    <h2 className="settings-subtitle">What Oni sees</h2>
    <Sight page={page} />
    <SettingsGroup>
      <Toggle page={page} id="vision-managers" name="hideManagers" label="Hide password managers" help="Their windows are blacked out in the pictures. While the system asks for a password there is no picture at all." />
    </SettingsGroup>

    <h2 className="settings-subtitle">Who gets your screen</h2>
    <Recipients page={page} />
  </>;
}
