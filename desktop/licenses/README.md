- **Runtime** [OMP](https://github.com/can1357/oh-my-pi) · [Prowl Engine](https://github.com/neur0map/prowl-engine) · [RTK](https://github.com/rtk-ai/rtk) · [Ponytail](https://github.com/DietrichGebert/ponytail) · [Ryoku](https://github.com/Ryoku-dev/ryoku)
- **Interface** [T3 Code](https://github.com/pingdotgg/t3code) · [Orca](https://github.com/stablyai/orca) · [Paperclip](https://github.com/paperclipai/paperclip)
- **Art and type** [Open Bot Avatar](https://github.com/DominikScholz/open-bot-avatar) · [Phosphor Icons](https://github.com/phosphor-icons/react) · [IBM Plex Sans](https://github.com/IBM/plex)

---

## Ryoni

[Ryoni](https://github.com/Ryoku-dev/ryoni) is released under the [GNU GPL version 3](../../LICENSE).

## Runtime and desktop

- The built-in Ryoni harness uses the [Pi SDK](https://github.com/earendil-works/pi/tree/v1.10.0). [MIT license](pi-MIT.txt)
- Its web search follows [pi-web-access](https://github.com/nicobailon/pi-web-access/tree/v0.48.0) for the keyless DuckDuckGo HTML and Exa MCP requests. [MIT license](pi-web-access-MIT.txt)
- [OMP](https://github.com/can1357/oh-my-pi) is the default harness. Ryoni includes its official installer. [MIT license](omp.txt)
- Ryoni can also run [Claude Code](https://github.com/anthropics/claude-code), [Codex](https://github.com/openai/codex), [OpenCode](https://github.com/anomalyco/opencode), [Pi CLI](https://github.com/earendil-works/pi) and [little-coder by Itay Inbar](https://github.com/itayinbarr/little-coder). They are not part of the package. Each is installed from npm on request, under its own license.
- Keeping one chat across several of them follows [T3 Code’s provider layer](https://github.com/pingdotgg/t3code/tree/67cbebd6bbc3713fe48a4263532a1aeb3a53895c/packages/provider-core). [MIT license](t3code-MIT.txt)
- [Prowl Engine](https://github.com/neur0map/prowl-engine) indexes projects locally for code search and source references. [MIT license](prowl.txt)
- [RTK OSS v1.3.0](https://github.com/rtk-ai/rtk/releases/tag/v1.3.0) shortens command output. [Apache 2.0 license](rtk.txt)
- Ten starter skills come from **Orca**’s [bot skills](https://github.com/stablyai/orca/tree/6c014e4c3c5bee6a13a12608a4604533eb19880d/src/main/bots/bot-template-skills), with small wording changes: CI failure, dependencies, issue triage, release notes, release readiness, security, spec, status brief, feedback themes and incident timeline. Debug and Review include steps from two more. [MIT license](orca-MIT.txt)
- The Lead work, Conversations, Browser, Show results and Ask for a secret skills adapt ideas from [T3 Code’s agent instructions](https://github.com/pingdotgg/t3code/blob/67cbebd6bbc3713fe48a4263532a1aeb3a53895c/packages/provider-core/src/server/orchestrationInstructions.ts) and [Orca’s orchestration guide](https://github.com/stablyai/orca/blob/6c014e4c3c5bee6a13a12608a4604533eb19880d/src/cli/skills/guides/orchestration.md). MIT licenses: [T3 Code](t3code-MIT.txt) and [Orca](orca-MIT.txt)
- [Ponytail by DietrichGebert](https://github.com/DietrichGebert/ponytail/tree/542ac6b59d2a178360218b27d3a4cd438fcea19e/skills/ponytail) guides coding tasks toward simple, complete changes. [MIT license](ponytail.txt)
- The built-in Ryoni harness adapts the workflow, debugging, test-driven development and verification skills from [Superpowers v7.1.0](https://github.com/obra/superpowers/tree/522986dabe61efd8bee711a6ffe30df679cf6195/skills) into shorter, self-contained guides. [MIT license](superpowers-MIT.txt)
- Ryoni adapts [Matt Pocock’s Wayfinder](https://github.com/mattpocock/skills/tree/665a2d04a818b88e57e5f535f958794134857c25/skills/engineering/wayfinder) for decision maps in chat. [MIT license](wayfinder-MIT.txt)
- [Ryoku](https://github.com/Ryoku-dev/ryoku) supplies the desktop appearance bridge and color palettes. [GPL license](../../LICENSE)
- [cron-parser](https://github.com/harrisiirak/cron-parser) and [rrule](https://github.com/jkbrzt/rrule) calculate when automations run. [MIT license](cron-parser-MIT.txt) and [BSD license](rrule-BSD.txt)

## Interface

- Ryoni adapts several parts of **T3 Code**, including [buttons, text fields and the sidebar](https://github.com/pingdotgg/t3code/tree/98a435d242584e85c1053ce7996f6e0e6ed9f9c8), [workspace dialogs and settings](https://github.com/pingdotgg/t3code/tree/0546d8a7003288140259faa75bdaa2700350ba20), and [patterns for tooltips, model selection, idle chats and snoozing](https://github.com/pingdotgg/t3code/tree/be97dbc73dc463b45ebbf2db21160be5468c766a), and the [chat layout, side panel, command palette and colors](https://github.com/pingdotgg/t3code/tree/84246c6753edb74b91e47235c069926fc48a6644), and [dragging a chat into the composer, the record the agent gets for it, and typing to focus](https://github.com/pingdotgg/t3code/tree/67cbebd6bbc3713fe48a4263532a1aeb3a53895c/apps/web/src). The [shown pages, secret card, typing guard and alert sounds](https://github.com/pingdotgg/t3code/tree/67cbebd6bbc3) follow it too. [MIT license](t3code-MIT.txt)
- Ryoni uses **Orca**’s [tabs, switches, task status and Bot Home controls](https://github.com/stablyai/orca/tree/03d73f1932d9edb85841a0f37ae602948c528900) and [patterns for projects, bot conversations and connectors](https://github.com/stablyai/orca/tree/8fc87289a96d8103ec8fb0a9161a90b952abf11f). [MIT license](orca-MIT.txt)
- The [inbox, task page and run handling](https://github.com/paperclipai/paperclip/tree/4ce71b873a55101cc0894818c9ce6a5577f5f27c) follow **Paperclip**. [MIT license](paperclip-MIT.txt)
- Splitting a task into parts follows **Hermes Agent**’s [Kanban decomposer](https://github.com/NousResearch/hermes-agent). Learning from finished chats follows its background review, and the rule that a note needs your exact words comes from [OMP](https://github.com/can1357/oh-my-pi). A goal that keeps going, and the check it has to pass before it counts as done, follow OMP’s goal mode. MIT licenses: [Hermes Agent](hermes-agent-MIT.txt) and [OMP](omp.txt)
- Computer use follows [Freefall](https://github.com/walidboulanouar/freefall/tree/67d375713405aab12cea4bc5eadab121d822af71): steps written as short lines that run while the model is still writing, its word lists for actions that need your yes, and many of Oni Vision's settings. [MIT license](freefall-MIT.txt)
- Oni Vision's program reads the screen and moves the mouse with code from Ryoku’s own agent. It includes [go-text](https://github.com/go-text/typesetting), [xgb](https://github.com/jezek/xgb), [dbus](https://github.com/godbus/dbus) and parts of [Go’s own libraries](https://go.dev). Their licenses are in `runtime/oni-vision-LICENSES.txt`.
- [xterm.js](https://github.com/xtermjs/xterm.js) draws the terminal. [MIT license](xterm-MIT.txt)
- [highlight.js](https://github.com/highlightjs/highlight.js) colors code. [BSD license](highlightjs-BSD.txt)

## Artwork and type

- Ryoni’s original avatars used [Open Bot Avatar](https://github.com/DominikScholz/open-bot-avatar) and its [gallery](https://github.com/DominikScholz/open-bot-avatar/tree/e10afe49d46da8ffcc6545f5d6e8ba1de4ea8c5d/gallery). [MIT license](open-bot-avatar-MIT.txt)
- The 24 jelly onis are Ryoni’s own. The app draws them in code, in `desktop/src/ui/jelly`.
- [Phosphor Icons](https://github.com/phosphor-icons/react) supplies the interface icons. [MIT license](phosphor-MIT.txt)
- [IBM Plex Sans](https://github.com/IBM/plex) is Ryoni’s interface typeface. [Open Font License](ibm-plex-sans-OFL.txt)
- [Orca’s OMP icon](https://github.com/stablyai/orca/blob/8fc87289a96d8103ec8fb0a9161a90b952abf11f/src/renderer/src/components/agent/icons/agent-icon-glyphs.tsx#L29-L62) has a tighter crop in Ryoni’s sidebar. [Orca](https://github.com/stablyai/orca/tree/8fc87289a96d8103ec8fb0a9161a90b952abf11f) also provided the OpenAI, Claude, OpenCode, Pi, Google and connector marks. [MIT license](orca-MIT.txt)
- [Composio’s logo catalog](https://logos.composio.dev/api/composio) supplies additional app logos. All brand marks identify the corresponding services.

## Additional notices

[Cliplab](cliplab-MIT.txt) · [YAML](yaml-ISC.txt)

The app package includes Node’s license in `runtime`, Electron and Chromium notices in `electron`, and dependency notices in `desktop/licenses`.
