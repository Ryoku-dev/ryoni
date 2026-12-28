import { useEffect, useRef, useState } from "react";
import { botCharacters, characterIds, type BotCharacter } from "../bot-characters";
import type { VisionPointer, VisionSettings } from "../vision-api";
import { said } from "../components/computer-task";
import { BotPortrait } from "../ui/bot-portrait";
import { Button } from "../ui/button";
import { visionCell } from "../ui/jelly/sheet";
import { SettingsGroup } from "../ui/settings-group";
import { Tooltip } from "../ui/tooltip";
import { VisionPreview } from "./preview";
import { ask, Problem, Row, Segmented, Toggle, type Page } from "./settings-parts";

const pointers: [VisionPointer, string][] = [["tail", "Tail"], ["jelly", "Jelly"], ["glass", "Glass"], ["classic", "Classic"]];

/** One pointer as the overlay will draw it, shadow and all, so the pale ones show on white. */
function PointerArt({ pointer, mascot }: { pointer: VisionPointer; mascot: BotCharacter | "" }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const side = Math.round(44 * devicePixelRatio), sheet = canvas.current!;
    sheet.width = sheet.height = side;
    sheet.getContext("2d")!.drawImage(visionCell(mascot || "crown", pointer, side), 0, 0);
  }, [pointer, mascot]);
  return <canvas ref={canvas} aria-hidden="true" />;
}

function Stage({ page }: { page: Page }) {
  const [showing, setShowing] = useState(false);
  const [error, setError] = useState("");
  const overlay = page.check?.parts.find(part => part.id === "overlay");
  const blocked = overlay && !overlay.ok ? overlay.why || "Oni cannot draw on this desktop." : "";
  async function demo() {
    setShowing(true);
    setError("");
    try { await ask({ op: "vision-demo" }); }
    catch (cause) { setError(said(cause, "Oni could not come on screen.")); }
    finally { setShowing(false); }
  }
  return <div className="vision-stage" data-setting="vision-demo">
    <VisionPreview settings={page.settings} />
    <div>
      {error ? <Problem>{error}</Problem> : <p>{blocked || "Every choice below shows here at once."}</p>}
      <Button type="button" size="sm" variant="secondary" disabled={showing || !!blocked} onClick={() => void demo()}>
        {showing ? "Look at your screen" : "Show it on my screen"}</Button>
    </div>
  </div>;
}

export function Look({ page }: { page: Page }) {
  const { settings, errors, save, check } = page;
  const { mascot } = settings;
  const follow = check?.parts.find(part => part.id === "follow");
  const picked = mascot ? `${botCharacters[mascot].name}, ${botCharacters[mascot].kind.toLowerCase()}` : "Just the pointer";
  return <>
    <Stage page={page} />
    <SettingsGroup>
      <Toggle page={page} id="vision-show" name="show" label="Show Oni and its pointer" help="Off leaves only the status with Stop, so nothing covers your work." />
    </SettingsGroup>

    <h2 className="settings-subtitle">Oni <small>{picked}</small></h2>
    <SettingsGroup data-setting="vision-mascot">
      <div role="radiogroup" aria-label="Oni">
        <div className="vision-onis">
          {characterIds.map(id => <Tooltip key={id} label={botCharacters[id].name} target={<label className="vision-pick">
            <input type="radio" name="vision-mascot" value={id} aria-label={botCharacters[id].name} checked={mascot === id} onChange={() => void save({ mascot: id }, "vision-mascot")} />
            <BotPortrait character={id} animate={mascot === id} />
          </label>} />)}
        </div>
        <label className="vision-choice vision-alone">
          <input type="radio" name="vision-mascot" value="" checked={!mascot} onChange={() => void save({ mascot: "" }, "vision-mascot")} />
          <span><strong>Just the pointer</strong><small>No oni beside it.</small></span>
        </label>
      </div>
      {errors["vision-mascot"] && <div className="settings-row"><Problem>{errors["vision-mascot"]}</Problem></div>}
    </SettingsGroup>

    <h2 className="settings-subtitle">Pointer</h2>
    <SettingsGroup>
      <div data-setting="vision-pointer">
        <div className="vision-pointers" role="radiogroup" aria-label="Pointer">
          {pointers.map(([id, name]) => <label className="vision-pick" key={id}>
            <input type="radio" name="vision-pointer" value={id} checked={settings.pointer === id} onChange={() => void save({ pointer: id }, "vision-pointer")} />
            <PointerArt pointer={id} mascot={mascot} />
            <span>{name}</span>
          </label>)}
        </div>
        <Problem>{errors["vision-pointer"]}</Problem>
      </div>
      <Row id="vision-size" label="Size" error={errors["vision-size"]}>
        <Segmented<VisionSettings["size"]> label="Size" value={settings.size} change={size => void save({ size }, "vision-size")}
          options={[["small", "Small"], ["normal", "Normal"], ["large", "Large"]]} />
      </Row>
      <Row id="vision-speed" label="Pointer speed" error={errors["vision-speed"]}>
        <Segmented<VisionSettings["pointerSpeed"]> label="Pointer speed" value={settings.pointerSpeed} change={pointerSpeed => void save({ pointerSpeed }, "vision-speed")}
          options={[["slow", "Slow"], ["normal", "Normal"], ["fast", "Fast"]]} />
      </Row>
    </SettingsGroup>

    <h2 className="settings-subtitle">On screen</h2>
    <SettingsGroup>
      <Toggle page={page} id="vision-trail" name="trail" label="Trail" help="Drops behind the pointer as it flies. The Tail pointer leaves none." />
      <Toggle page={page} id="vision-glow" name="glow" label="Light up the screen edge while Oni works" />
      <Toggle page={page} id="vision-labels" name="labels" label="Say what it is doing beside the pointer" />
      <Toggle page={page} id="vision-idle" name="idle" label="Keep Oni on screen between tasks" />
      {settings.idle && <Toggle page={page} id="vision-follow" name="follow" label="Follow my pointer"
        off={follow && !follow.ok ? follow.why || "This desktop does not say where your pointer is." : undefined} />}
    </SettingsGroup>

    <h2 className="settings-subtitle">Drawing and pictures</h2>
    <SettingsGroup>
      <Toggle page={page} id="vision-draw" name="draw" label="Let Oni draw on the screen" help="Boxes, arrows, numbered steps and notes, to show you something." />
      <Toggle page={page} id="vision-see-drawings" name="seeDrawings" label="Oni sees its own drawings" help="So it can check where they landed."
        off={settings.draw ? undefined : "Oni is not drawing, so there is nothing to see."} />
      <Toggle page={page} id="vision-see-oni" name="seeOni" label="Oni sees itself" help="Off keeps the oni, its pointer and the status out of the pictures the model gets." />
    </SettingsGroup>
  </>;
}
