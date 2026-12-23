import { ArrowLeftIcon, CalendarDotsIcon, CaretRightIcon, ChatTeardropTextIcon, CpuIcon, PencilSimpleIcon, PlusIcon } from "@phosphor-icons/react";
import { useRef, useState, type FormEvent } from "react";
import type { EngineCall } from "../engine-api";
import { githubWatchFor } from "../bot-connectors-api";
import { permissionLabels, type Bot, type ModelSelection, type Permission } from "../model";
import { ChoiceSelect } from "../ui/choice-select";
import { BotPortrait, CharacterPicker, characterOf } from "../ui/bot-portrait";
import { Button } from "../ui/button";
import { Overlay } from "../ui/overlay";
import { BotFolder } from "./bot-folder";
import { BotMemoryScope } from "./bot-memory";
import { botCharacters, nextCharacters } from "../bot-characters";
import { modelLabel } from "../harness/pool-api";
import { ModelFields, OfferRyoniAuto, botStartModel, useResolvedBotModel } from "./model-fields";
import "./bot-editor.css";

type Starter = Pick<Bot, "name" | "character" | "jobTitle" | "purpose" | "instructions"> & { first: string; question?: string };
export const starters: Starter[] = [
  { name: "Mei", character: "star", jobTitle: "Everyday helper",
    purpose: "Handle lists, reminders and short errands for you.",
    instructions: "Ask what needs doing and by when. Keep lists short, write down what you are asked to remember and confirm before sending or changing anything.",
    first: "Help me get organised. Ask what is on my mind this week.",
    question: "What would you like help with this week?" },
  { name: "Sora", character: "rocket", jobTitle: "Code reviewer",
    purpose: "Catch regressions and suggest focused tests for a change.",
    instructions: "Ask for the diff or relevant code. Start with reproducible problems, cite the file and line when known and give a regression test. Distinguish review from tests you actually ran.",
    first: "Review a change with me. Ask for the diff and what I expect it to do.",
    question: "Which change should I review, and what should it do? Paste the diff or point me to the files." },
  { name: "Kiko", character: "sprout", jobTitle: "Daily planner",
    purpose: "Turn a busy day into a short, realistic plan.",
    instructions: "Ask about hard deadlines, time available and energy. Pick three priorities, make room for breaks and call out what can wait. Confirm before scheduling anything.",
    first: "Help me plan today. Ask me about my priorities and how much time I have.",
    question: "What are your priorities today, and how much time do you have?" },
  { name: "Haru", character: "magnifier", jobTitle: "Research partner",
    purpose: "Compare options and trace claims back to their sources.",
    instructions: "Clarify the decision and criteria. Use sources supplied or available tools, attribute claims, flag gaps and give a recommendation with tradeoffs. Never invent citations.",
    first: "I need to compare two options. Ask me what they are and what matters most.",
    question: "Which two options are you considering, and what matters most to you?" },
  { name: "Momo", character: "chat", jobTitle: "Writing editor",
    purpose: "Polish a draft while keeping it in your voice.",
    instructions: "Ask for the audience, intent and draft. Preserve the author’s tone and facts. Return one clean revision and briefly explain the most important edit.",
    first: "Help me rewrite a message. Ask who it’s for and what I want them to do.",
    question: "Paste the message you’d like to revise. Who’s it for, and what do you want them to do?" },
  { name: "Ren", character: "book", jobTitle: "Learning coach",
    purpose: "Explain a tricky subject and check what clicked.",
    instructions: "Start from the learner’s current knowledge. Use one worked example and one short exercise at a time. Wait for their attempt before explaining the solution.",
    first: "Let’s learn something together. Ask what I’m studying and what’s confusing me.",
    question: "What are you studying, and which part is giving you trouble?" },
  { name: "Yuki", character: "shield", jobTitle: "Release tester",
    purpose: "Build a test plan around the paths users care about.",
    instructions: "Ask for the release scope and supported environments. Prioritize common journeys and risky changes. Give steps, expected results and stop conditions. Label untested cases.",
    first: "Help me plan a release check. Ask about the biggest change and who it affects.",
    question: "What’s the biggest change in this release, and who will it affect?" },
];

// The role's opening goal is only offered when the owner turns on "Start work immediately". It never
// pre-fills the first message, which a sample about another job would turn into a draft nobody wrote.
type Setup = { profile: Bot; first: string; start?: boolean; question?: string; sample?: { first: string; question?: string } };
type Props = { bot: Bot; roster: Bot[]; inherited: ModelSelection; call: EngineCall; firstDraft?: string; scheduling?: boolean; close: () => void; save: (bot: Bot, first: string, start?: boolean, question?: string) => void };

export function NewBotDialog({ bot, roster, inherited, call, firstDraft, scheduling, close, save }: Props) {
  const [roles] = useState(() => {
    const used = new Set(roster.map(characterOf));
    const reserved = new Set(starters.map(role => role.character));
    const available = nextCharacters(roster, Infinity).filter(id => !reserved.has(id));
    return starters.map(role => role.character && used.has(role.character) ? { ...role, character: available.shift() ?? role.character } : role);
  });
  const [selected, setSelected] = useState("");
  const [drafts, setDrafts] = useState<Record<string, Setup>>({});
  const edited = useRef(false);
  const [confirm, setConfirm] = useState(false);
  const leave = () => edited.current ? setConfirm(true) : close();
  const [showModel, setShowModel] = useState(false);
  const [showPets, setShowPets] = useState(false);
  const [purpose, setPurpose] = useState("");
  const name = useRef<HTMLInputElement>(null);
  const setup = drafts[selected];
  const draft = setup?.profile ?? bot;
  const watch = !scheduling && githubWatchFor(draft.purpose);
  const character = characterOf(draft);
  const duplicate = roster.some(item => item.name.trim().toLowerCase() === draft.name.trim().toLowerCase());
  const resolved = useResolvedBotModel(call, draft, inherited, undefined, !!setup && !showModel);
  function choose({ first, question, ...role }: Starter) {
    const key = role.jobTitle || "custom";
    const names = new Set(roster.map(item => item.name.trim().toLowerCase()));
    let name = role.name;
    for (let n = 2; name && names.has(name.toLowerCase()); n++) name = role.name + " " + n;
    const prior = drafts[key];
    const entry: Setup = prior ?? { profile: { ...bot, ...botStartModel(inherited), ...role, name }, first: firstDraft ?? "", sample: firstDraft === undefined && first ? { first, question } : undefined };
    setDrafts({ ...drafts, [key]: key === "custom" ? { ...entry, profile: { ...entry.profile, purpose: purpose.trim() } } : entry });
    setSelected(key);
    setShowModel(false);
    setShowPets(false);
  }

  function patch(value: Partial<Bot>, first = setup.first, start = setup.start) {
    edited.current = true;
    if (selected === "custom" && value.purpose !== undefined) setPurpose(value.purpose);
    setDrafts({ ...drafts, [selected]: { profile: { ...draft, ...value }, first, start, sample: setup.sample, question: first === setup.first ? setup.question : undefined } });
  }
  function toggleStart(start: boolean) {
    const { sample } = setup;
    if (!sample) { patch({}, setup.first, start); return; }
    edited.current = true;
    const fill = start && !setup.first.trim(), clear = !start && setup.first === sample.first;
    setDrafts({ ...drafts, [selected]: { ...setup, start, first: fill ? sample.first : clear ? "" : setup.first,
      question: fill ? sample.question : clear ? undefined : setup.question } });
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!draft.name.trim() || duplicate || (setup.start && !setup.first.trim())) { name.current?.focus(); return; }
    save({ ...draft, name: draft.name.trim(), jobTitle: draft.jobTitle?.trim(), purpose: draft.purpose.trim(),
      instructions: draft.instructions.trim(), character }, setup.first.trim(), setup.start, setup.start ? setup.question : undefined);
  }

  if (confirm) return <Overlay open title="Discard this bot setup?" close={() => setConfirm(false)}
    footer={<>
      <Button variant="outline" autoFocus onClick={() => setConfirm(false)}>Keep editing</Button>
      <Button variant="destructive" onClick={close}>Discard changes</Button>
    </>}>
    <p>Closing now will clear the changes you made to these roles.</p>
  </Overlay>;

  if (!setup) return <Overlay open title={scheduling ? "Create a bot for this schedule" : "Create a bot"} close={leave}
    description={scheduling ? "Choose a role for this task. You’ll review the prompt and timing before anything runs." : firstDraft ? "Choose a role for this discussion. Your excerpt will open as an editable draft." :
      "Describe what you want help with or pick a role. Each bot has its own chats, files and memory."}>
    <form className="bot-description" onSubmit={event => {
      event.preventDefault();
      choose({ ...bot, name: botCharacters[characterOf(bot)].name, first: "" });
    }}>
      <textarea data-initial-focus="" aria-label="Describe your bot" rows={2} maxLength={600} value={purpose}
        onChange={event => { setPurpose(event.target.value); edited.current = true; }}
        onKeyDown={event => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); }
        }} placeholder="Keep my reading list and suggest what to read next…" />
      <Button size="sm" type="submit" variant={purpose.trim() ? "default" : "outline"}>{purpose.trim() ? <>Continue <CaretRightIcon /></> : <><PlusIcon /> Start from scratch</>}</Button>
    </form>
    <div className="bot-starters">
      {roles.map(starter => <button type="button" key={starter.name} onClick={() => choose(starter)} aria-label={starter.jobTitle}>
        <BotPortrait character={starter.character!} />
        <span><strong>{starter.jobTitle}</strong><small>{starter.purpose}</small></span><CaretRightIcon />
      </button>)}
    </div>
  </Overlay>;

  return <Overlay open title="Set up your bot" close={leave} footer={<>
      <Button size="sm" variant="ghost-muted" onClick={() => setSelected("")}><ArrowLeftIcon /> Roles</Button>
      <Button size="sm" type="submit" form="new-worker-form" disabled={!draft.name.trim() || duplicate || setup.start && !setup.first.trim()}>
        {scheduling ? <><CalendarDotsIcon /> Create bot and continue</> : <><ChatTeardropTextIcon /> {setup.start ? "Create and start" : "Create and open chat"}</>}
      </Button>
    </>}>
    <form id="new-worker-form" className="create-bot-form" onSubmit={submit}>
      <div className="create-bot-layout">
        <button className="create-bot-preview" type="button" aria-label="Change pet" title="Change pet" aria-expanded={showPets}
          onClick={() => setShowPets(value => !value)}>
          <BotPortrait character={character} animate /><PencilSimpleIcon size={13} />
        </button>
        <label className="field"><span>Name</span><input ref={name} name="name" autoFocus required maxLength={80} aria-invalid={duplicate || undefined}
          aria-describedby={duplicate ? "duplicate-bot-name" : undefined} value={draft.name} onChange={event => patch({ name: event.target.value })} placeholder="Rin" /></label>
        <label className="field"><span>Role <small>Optional</small></span><input name="jobTitle" maxLength={60}
          value={draft.jobTitle ?? ""} onChange={event => patch({ jobTitle: event.target.value })} placeholder="Release reviewer" /></label>
      </div>
      {duplicate && <small id="duplicate-bot-name" role="alert">A bot already uses that name. Choose another so it’s easy to find.</small>}
      {showPets && <CharacterPicker value={character} choose={choice => patch({ character: choice })} />}
      <label className="field"><span>What should this bot do?</span><textarea name="purpose" rows={2} maxLength={600}
        value={draft.purpose} onChange={event => patch({ purpose: event.target.value })} placeholder="Describe its job in a sentence or two." />
        {watch && <small>Review the {watch.watchMinutes}-minute watch for {watch.target} in Home Chat after creation. The first goal runs once.</small>}</label>
      <BotFolder project={draft.project} change={project => patch({ project })} />
      {!scheduling && <div className="field"><label className="field"><span>{setup.start ? "First goal" : "First message"} <small>{setup.start ? "Required" : "Optional"}</small></span><textarea name="first" rows={firstDraft ? 4 : 2} maxLength={12000}
        value={setup.first} onChange={event => patch({}, event.target.value)} placeholder="What would you like to do first?" />
      </label>
        <label className="bot-start-now"><input type="checkbox" checked={!!setup.start}
          onChange={event => toggleStart(event.target.checked)} />
          <span>Start work immediately<small>{setup.start ? setup.question ? "Your bot will ask for the details in chat before it starts." : "Follow progress and get the reviewed result in chat." : "Leave off to review the draft in chat first."}</small></span></label></div>}
      <div className="create-bot-model">
        <div><CpuIcon size={15} /><span>Model</span><small>{resolved.model?.name || (draft.provider === "auto" ? modelLabel(inherited.provider, inherited.model) : modelLabel(draft.provider, resolved.model?.id ?? draft.model)) ||
          (resolved.loading ? "Checking available models…" : "Choose a model before sending")}</small>
          <Button size="xs" variant="ghost-muted" aria-expanded={showModel} onClick={() => setShowModel(value => !value)}>{showModel ? "Done" : "Change"}</Button></div>
        {!showModel && draft.provider === "auto" && !resolved.loading && !resolved.model && <OfferRyoniAuto call={call} choose={patch} />}
        {showModel && <ModelFields value={draft} change={patch} call={call} inherited={inherited} />}
        <div className="create-bot-access">
          <span>Access<small data-warning={draft.permission === "full" || undefined}>{draft.permission === "full" ? "Can change files and run commands without asking."
            : draft.permission === "ask" ? "Asks before changing files or running commands." : "No commands or file changes."}</small></span>
          <ChoiceSelect compact aria-label="Worker access" value={draft.permission} onValueChange={permission => patch({ permission: permission as Permission })}>
            {Object.entries(permissionLabels).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </ChoiceSelect>
        </div>
        <details className="bot-behavior" key={selected}>
          <summary>Instructions and memory</summary>
          <label className="field"><textarea name="instructions" aria-label="Bot instructions" rows={4} maxLength={12000}
            value={draft.instructions} onChange={event => patch({ instructions: event.target.value })} placeholder="How should this bot approach its work?" /></label>
          <BotMemoryScope value={draft.memoryUse} change={memoryUse => patch({ memoryUse })} />
        </details>
      </div>
    </form>
  </Overlay>;
}
