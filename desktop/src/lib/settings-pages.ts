// The Settings pages and the words that find them. This is the index the search box promises from,
// so it lives apart from the page markup: a row may only be offered when the page can show it.
import {
  BrainIcon as Brain, BrowserIcon, ChartBarIcon, ChatsCircleIcon, ChatTeardropTextIcon, CpuIcon, DesktopTowerIcon, EyeIcon, FlowArrowIcon, HardDrivesIcon,
  InfoIcon, MicrophoneIcon, PlugsIcon, PuzzlePieceIcon as Puzzle, ScanIcon as ScanSearch, SlidersHorizontalIcon as SlidersHorizontal,
  StackIcon, TerminalWindowIcon as Terminal, VaultIcon,
} from "@phosphor-icons/react";
import type { Icon } from "@phosphor-icons/react";

export interface SettingsDestination {
  id: string;
  label: string;
  icon: Icon;
  group?: string;
  /** Search matches it. The page title is the label, so nav and title read alike. */
  heading?: string;
  description?: string;
  keywords?: string;
  rows?: readonly (readonly [key: string, label: string, keywords: string])[];
}

/** A result the owner can press: a page, and the row on it when the search named one. */
export type SearchResult = { id: string; label?: string; row?: string };

/** What this machine can show right now. `desktop` is true once the shell reported its colours. */
export interface SettingsMachine {
  follow: boolean;
  shell: boolean;
  desktop: boolean;
  ryoport?: string;
  /** False once OMP is missing or turned off: its pages have nothing to manage. Unknown counts as present. */
  omp?: boolean;
}

export const settingsSections: SettingsDestination[] = [
  { id: "general", label: "General", icon: SlidersHorizontal, group: "Ryoni", heading: "General",
    keywords: "theme dark light color mode daemon background startup autostart notifications notify sound privacy keys security access permissions agent",
    rows: [["color-mode", "Color mode", "theme dark light system appearance"], ["ryoku-colors", "Colors", "theme accent palette appearance ryoku desktop look style light dark mode"], ["chat-alerts", "Chat alerts", "notifications notify sound finish needs you"],
      ["start-at-sign-in", "Start at sign-in", "daemon background startup autostart"], ["service-status", "Service status", "background running"],
      ["privacy-keys", "Your model keys", "provider key token secret sign in stored keyring permissions"],
      ["keys-folder", "Keys folder", "keys files folder file plain stored where keyring permissions"],
      ["privacy-access", "What an agent may do", "access permissions read only ask approval full files commands shell browser desktop"],
      ["last-press", "The last press", "send pay buy post delete confirm desktop computer use password card"],
      ["privacy-network", "What leaves this computer", "network internet web search duckduckgo exa telemetry page fetch privacy"],
      ["time-zone", "Time zone", "time timezone clock schedule routine automation"] ] },
  { id: "chat", label: "Chat", icon: ChatsCircleIcon, group: "Ryoni", heading: "Chat appearance",
    description: "Adjust how you read project and bot conversations.", keywords: "size font type zoom compact text message spacing code wrap lines tools activity steps work summary quiet expanded hide threads settle inactive inactivity archive",
    rows: [["chat-text", "Text and spacing", "font size zoom compact large composer"], ["completed-work", "Completed work", "tools activity steps summary quiet expanded"],
      ["wrap-code", "Wrap code lines", "line breaks horizontal scroll"], ["settle-chats", "Settle inactive chats", "archive idle history threads days settle"],
      ["recently-deleted", "Recently deleted", "trash deleted chats restore delete now 30 days"]] },
  { id: "voice", label: "Voice", icon: MicrophoneIcon, group: "Ryoni", keywords: "microphone dictation speech to text transcription translation read aloud speak replies text to speech espeak playback project dictionary vocabulary",
    rows: [["dictation", "Dictation in chat", "speech to text enable microphone"], ["transcription", "Transcribe with", "local device remote cloud"],
      ["voice-language", "Language", "transcription locale"], ["voice-input", "Input device", "microphone audio recording"],
      ["test-microphone", "Test microphone", "mic input level"]] },
  { id: "models", label: "Models", icon: FlowArrowIcon, group: "Ryoni", heading: "Models and providers",
    keywords: "Ember Ryoku account API key subscription sign in Claude ChatGPT Copilot OpenAI Anthropic Google Gemini OpenRouter Mistral DeepSeek xAI Groq Cerebras NVIDIA custom server endpoint base URL fetch models OpenAI-compatible free models pool gateway router fallback failover passthrough quota rate limit usage left Ryoni Free Auto Paid cost price money spend spending charge billing",
    description: "Connect an API key or subscription to Ryoni. For other agents, sign in under Other agents.",
    rows: [["ryoni-auto", "Ryoni Auto", "model pool fallback free paid default cost price money spend charge usage"], ["provider-add", "Add a provider", "API key free plan paid subscription custom server"]] },
  { id: "local-models", label: "Local models", icon: CpuIcon, group: "Ryoni",
    description: "Run models on this computer. Ryoni finds the ones your hardware can hold, downloads them and starts them when a chat needs one.",
    keywords: "local LLM offline private GGUF llama.cpp Strata Ollama LM Studio vLLM unsloth Hugging Face quant quantization compression GPU VRAM CUDA Vulkan ROCm graphics card hardware memory download run on this computer",
    rows: [["local-find", "Find a model", "search download hugging face gguf quant size recommended suggested fits hardware"], ["local-models", "Your local models", "installed turn on off enable disable switch load unload test delete context length temperature"],
      ["local-llama", "llama.cpp engine", "install update build cuda vulkan rocm cpu gpu"], ["local-ollama", "Ollama engine", "install update library pull"], ["local-ollama-account", "Ollama account", "sign in log in cloud models plan"], ["local-strata", "Strata engine", "install large mixture of experts moe low vram"],
      ["local-pick", "Ryoni Local uses", "which model automatic private offline"], ["local-idle", "Unload when idle", "memory free sleep minutes"], ["local-reserve", "Graphics memory to leave free", "vram reserve games desktop"], ["local-loaded", "Models in memory at once", "several parallel"],
      ["local-folder", "Models folder", "disk location path move storage"], ["local-folders", "Look for models here too", "lm studio cache folder path"], ["local-token", "Hugging Face token", "gated licence access key"],
      ["local-serve", "Use local models in other apps", "server endpoint OpenAI-compatible base URL api key"], ["local-server", "A server you already run", "lm studio vllm localhost base url custom local server"]] },
  { id: "vision", label: "Oni Vision", icon: EyeIcon, group: "Ryoni", description: "How Oni sees and uses this computer.",
    keywords: "computer use cursor mascot freefall screen mouse keyboard desktop control automation agent private mode voice pointer shortcut memory history",
    rows: [["vision-enabled", "Turn on Oni Vision", "enable disable off computer use"], ["vision-check", "Check this computer", "doctor diagnose report problem wayland x11 permissions"],
      ["vision-mode", "How Oni works", "drive background guide dry run mode"], ["vision-drive", "Let Oni use the mouse and keyboard", "allow consent control input"],
      ["vision-pace", "Pace", "careful normal fast speed"], ["vision-model", "Model for computer use", "automatic model provider ember"],
      ["vision-speak", "Speak answers", "voice read aloud text to speech microphone"], ["vision-key-ask", "Open the ask box", "shortcut keys hotkey keybind"],
      ["vision-key-stop", "Stop Oni", "shortcut keys hotkey keybind escape panic"], ["vision-key-talk", "Talk to Oni", "shortcut keys hotkey keybind push to talk voice microphone dictation"], ["vision-key-live", "Live voice shortcut", "shortcut keys hotkey keybind voice microphone"],
      ["vision-live", "Talk without keys", "live voice conversation microphone hands free listen"], ["vision-live-pause", "Answer after a pause", "live voice silence wait"], ["vision-show", "Show Oni and its pointer", "hide mascot cursor buddy"], ["vision-demo", "Show it on my screen", "preview demo try tour"],
      ["vision-mascot", "Oni", "mascot character jelly pet buddy"], ["vision-pointer", "Pointer", "cursor tail jelly glass classic arrow"],
      ["vision-size", "Size", "small large bigger cursor oni"], ["vision-speed", "Pointer speed", "cursor slow fast"], ["vision-trail", "Trail", "cursor drops effect"],
      ["vision-glow", "Light up the screen edge while Oni works", "glow border working"], ["vision-labels", "Say what it is doing beside the pointer", "labels caption bubble status"],
      ["vision-idle", "Keep Oni on screen between tasks", "idle stay visible"], ["vision-follow", "Follow my pointer", "follow cursor companion"],
      ["vision-draw", "Let Oni draw on the screen", "annotate boxes arrows notes highlight"], ["vision-see-drawings", "Oni sees its own drawings", "screenshot annotations"],
      ["vision-see-oni", "Oni sees itself", "screenshot capture hide overlay"], ["vision-press", "The last press", "confirm send pay buy post delete sign in approve safety"],
      ["vision-countdown", "When you do not answer", "countdown timeout confirmation wait"], ["vision-tolerance", "When you touch the mouse", "take over sensitivity assistive gamepad tremor"],
      ["vision-private", "What Oni sees", "private mode one app whole screen share capture"], ["vision-managers", "Hide password managers", "privacy secrets 1password bitwarden keepass"],
      ["vision-recipients", "Pictures of your screen", "who gets your screen privacy provider consent agree data screenshots"], ["vision-remember", "Remember my preferences and recent tasks", "memory forget delete"],
      ["vision-notes", "Notes for one app", "per app instructions"], ["vision-history", "Keep a history", "tasks log delete"], ["vision-intro", "Run the introduction again", "onboarding welcome setup consent"]] },
  { id: "usage", label: "Usage", icon: ChartBarIcon, group: "Ryoni", heading: "Usage and allowances",
    description: "What your plans and pools have left, and what the last days cost.",
    keywords: "usage allowance plan pool used left quota limit reset free lane spend cost money tokens calls billing ember",
    rows: [["usage-allowance", "Plan and pool left", "allowance quota limit remaining reset free lane ember"], ["usage-spend", "Spend", "cost money tokens calls billing price"]] },
  { id: "ryoku", label: "Desktop", icon: DesktopTowerIcon, group: "Desktop", heading: "Ryoku desktop",
    keywords: "computer control voice appearance native shell ryoport ryossh ssh servers containers instant virtual machine iso installer testing agent desktop control CLI prompt harness",
    rows: [["ryoport", "Ryoport integration", "machines SSH servers containers ISO source checkout"],
      ["ryoku-desktop-control", "Agent desktop control", "approval permission local commands"]] },
  { id: "oni-helper", label: "Oni Helper", icon: ChatTeardropTextIcon, group: "Desktop",
    description: "Ask about selected text without leaving the app you’re using.",
    keywords: "system assistant floating bubble selection browser extension Chrome shortcut Super install service model" },
  { id: "browser-computer", label: "Browser and computer", icon: BrowserIcon, group: "Desktop", keywords: "web access control agent permissions screenshot desktop computer displays monitors screen sharing viewport automation headless chat browser",
    rows: [["agent-browser", "Agent browser", "obscura chromium engine headless read pages"],
      ["browser-access", "Agent access", "browser control permissions"], ["browser-panel", "Open panel on use", "show activity sidebar"],
      ["browser-viewport", "Default viewport", "browser size fit resolution"], ["web-appearance", "Web appearance", "page colors color mode dark light"]] },
  { id: "agents", label: "Other agents", icon: StackIcon, group: "Agents",
    keywords: "Ryoni OMP harnesses Claude Code Codex OpenCode Pi little-coder ACP Gemini Kimi Kiro Qwen Goose install sign in login account ChatGPT Copilot default model bots agents programs add agent",
    description: "Choose which agents can run your chats and manage their sign-ins.",
    rows: [["new-chat-agent", "New chats use", "default agent harness"], ["default-bot-model", "Default for bots", "shared fallback model"]] },
  { id: "memory", label: "Memory", icon: Brain, group: "Agents",
    description: "What Ryoni knows about you and your projects, and what it learned from your chats.", keywords: "memory shared notes about me user instructions learned learning hindsight mnemopi agents.md",
    rows: [["learn-chats", "Learn from chats", "self learning memory remember automatic review on off"], ["about-you", "About you", "about me notes preferences user instructions remember"],
      ["project-notes", "Projects", "project notes work journal log done decisions"], ["learned-skills", "Skills Ryoni wrote", "learned skill archive restore delete steps"],
      ["bot-notes", "Bots", "bot notes memory"], ["recent-learned", "Recent changes", "undo learned remembered forget history"]] },
  { id: "skills", label: "Skills", icon: Puzzle, group: "Agents", keywords: "skill management installed excluded project user skill.md ponytail debug review discover skills",
    description: "Skills in your profile work with every agent." },
  { id: "connectors", label: "Connectors", icon: PlugsIcon, group: "Agents", keywords: "apps plugins MCP tools integrations permissions bot grants import manifest" },
  { id: "secrets", label: "Secrets", heading: "Secrets in Agent Vault", icon: VaultIcon, group: "Agents", keywords: "agent vault security keys Composio Infisical API credentials access permissions Varlock project MCP commands passphrase unlock lock" },
  { id: "code-search", label: "Code search", heading: "Code search with Prowl", icon: ScanSearch, group: "Advanced",
    keywords: "prowl code intelligence index context savings projects structural search semantics local models tokens docs memory terminal install" },
  { id: "remote-machines", label: "Remote machines", icon: HardDrivesIcon, group: "Advanced", keywords: "environments remote SSH devices servers workspaces host port identity add SSH" },
  { id: "omp", label: "OMP", icon: Terminal, group: "Advanced", description: "Manage accounts, preferences and notes for Oh My Pi.",
    keywords: "update automatically version runtime goals accounts credentials providers memory" },
  { id: "about", label: "About", icon: InfoIcon, group: "Advanced", keywords: "version update RTK token savings shell release welcome credits licenses sponsor GitHub neur0map check for updates" },
];

/** Ryoku's colours come with the desktop's light or dark, so there is no mode to pick. */
export const hidesColorMode = (machine: SettingsMachine) => machine.follow && machine.shell && machine.desktop;

/** The Ryoku page's Ember row: what is off, what turning it on gives, and the action that exists. */
export function emberLine(state: "unknown" | "on" | "off") {
  if (state === "unknown") return { about: "Ryoni could not read the connection just now. Open Models and providers to try again.", action: "Models and providers" };
  if (state === "on") return { about: "On. New chats open on Ryoku Ember while your plan includes it, no API key needed. It works in Ryoni and Ryoku only.", action: "Models and providers" };
  return { about: "Off. Turn it on and Ryoni answers with your Ryoku Account, so there is no API key to paste.", action: "Turn it on in Models" };
}

/** A row the page cannot show is a row the search must not name. */
const without = (page: SettingsDestination, key: string): SettingsDestination => ({ ...page, rows: (page.rows ?? []).filter(([row]) => row !== key) });

/** The pages this machine has: no Ryoku page without a shell, and the Desktop group wears the shell's name. */
export function settingsPages(machine: SettingsMachine): SettingsDestination[] {
  const page = (section: SettingsDestination): SettingsDestination => {
    let next = section;
    if (section.id === "general" && !machine.shell) next = without(next, "ryoku-colors");
    if (section.id === "general" && hidesColorMode(machine)) next = without(next, "color-mode");
    // A switch with no app behind it is not something to set here, and not something to search for.
    if (section.id === "ryoku" && !machine.ryoport) next = without(next, "ryoport");
    return machine.shell && next.group === "Desktop" ? { ...next, group: "Ryoku" } : next;
  };
  return settingsSections.filter(section => (machine.shell || section.id !== "ryoku") && (machine.omp !== false || section.id !== "omp")).map(page);
}

/** The groups a query lists, and the flat order Enter and the arrow keys move through. */
export function searchPages(pages: readonly SettingsDestination[], query: string): { groups: { id: string; label: string; rows: SearchResult[]; sectionMatch: boolean }[]; matches: SearchResult[]; terms: string[] } {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matchesText = (...values: (string | undefined)[]) => {
    const text = values.join(" ").toLocaleLowerCase();
    // "approve" should find "approval": try the word without a common ending too.
    return terms.every(term => text.includes(term) || (term.length > 5 && text.includes(term.replace(/(?:ing|ed|es|e)$/, ""))));
  };
  // A page named for the word leads, then a page with a row named for it, before pages that only list it.
  const rank = (group: { label: string; rows: SearchResult[] }) => Number(group.label.toLocaleLowerCase().startsWith(terms[0])) * 2
    + Number(group.rows.some(item => item.label?.toLocaleLowerCase().startsWith(terms[0])));
  const groups = terms.length ? pages.flatMap(section => {
    const { id, label } = section;
    const rows: SearchResult[] = (section.rows ?? []).filter(([, title, words]) => matchesText(title, words, label)).map(([row, title]) => ({ id, row, label: title }));
    const sectionMatch = matchesText(label, section.group, section.heading, section.description, section.keywords);
    return sectionMatch || rows.length ? [{ id, label, rows, sectionMatch }] : [];
  }).sort((a, b) => rank(b) - rank(a)) : [];
  return { groups, matches: groups.flatMap(({ id, label, rows, sectionMatch }) => [...(sectionMatch ? [{ id, label }] : []), ...rows]), terms };
}
