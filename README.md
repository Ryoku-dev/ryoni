# Ryoni

A Linux desktop for conversations, coding and personal assistants. Ask a question, review a code change, or give a bot a recurring job. Ryoni includes its own harness, which runs chats, coding and every bot. It can also use OMP, Claude Code, Codex, OpenCode, Pi and little-coder for chats and coding when they are installed.

![A bot chat about a fix and its test, with Orbit’s workspace beside it](docs/bot-chat.png)

**[Start with a conversation](docs/CONVERSATIONS.md)** · Choose a role for a bot, set what it can do, and review its first message. Each bot has its own notes and a searchable library of replies and outputs. Open the chat browser to follow work, take control or attach an annotated screenshot.

**Pets** · Pick one of [24 jelly onis](docs/pets.webp) when creating a worker or in **Bot settings → Appearance**. They move while a bot works. Controller starts as Drop, the blue one from the chat screen. You can also ask Controller to give a worker a pet by name.

## Install

**Ryoku** · On builds with Ryoni support, open **Ryoku Settings → Installed apps → Ryoku apps**. Switch Ryoni on. The same row handles updates and removal.

**Other Linux desktops** · On x86-64 Linux with glibc, Git, FFmpeg and [desktop dependencies](docs/RELEASE.md#linux-requirements), run as your regular user.

```sh
curl -fL https://github.com/Ryoku-dev/ryoni/releases/latest/download/install.sh -o ryoni-install.sh
bash ryoni-install.sh
```

**Updates** · When a new release is available on your channel, select **Update** above **Settings**. On a per-user install, select **Download**, then **Install and restart** when your chats are idle. On Ryoku, **Update and restart** uses the same authorization prompt as Ryoku Settings. The popup shows the current step and elapsed time while Ryoku applies the update. Select **Hide** to dismiss it and **Updating** to check again. Check manually or manage automatic checks in **Settings → About**.

**Upgrading an older copy** · If About has no Ryoni update controls, quit Ryoni and run both installer commands above again as the same user with the original `XDG_DATA_HOME`. If you used the default, leave it unset. Your workspace and edited skills stay in place. On Ryoku, use **Installed apps** in Ryoku Settings.

If you see **“Existing …/bin/ryoni would be overwritten”**, leave the launcher in place. The installer couldn't confirm that the link belongs to this installation. [Check the install location](docs/RELEASE.md#launcher-conflicts) before retrying.

Use `bash ryoni-install.sh --remove` to uninstall a per-user copy while keeping your workspace.

Open **Ryoni** from the launcher. Connect a provider or explore first. Electron, Node, OMP (optional), [Prowl Engine](https://github.com/neur0map/prowl-engine) and [RTK](https://github.com/rtk-ai/rtk) are included. With OMP present, **Settings → About** controls its updates; it also controls whether new agent sessions should prefer shorter Git and test output.

![Ryoni welcome screen](docs/welcome.png)

**[New conversation](docs/new-conversation.png)** · Press **Ctrl+N** to open a draft. Pick a harness, model and reasoning effort where available. For coding, choose a project below the message box. Send the first message to create the conversation, or select **Start chat** to open it empty. **Explore project** and **Review changes** fill in a prompt you can edit before sending.

**Bots and goals** · Open **Bots → New bot** to create a personal assistant. It starts with its own folder and memory. Choose a project for coding. Pick a role and edit its first message, or check **Start work immediately** to make it a goal. With an unchanged starter, the bot asks for the details it needs in chat before doing any work. Start another goal with **New goal** or `/goal` in a Ryoni chat. The bots work in the background and return questions and reviewed results to your conversation. Open **Bot tools → Work history** for previous reports.

New chats and bots start with **Full access** for local files and commands. To review actions first, select **Ask for approval** before sending. A fresh workspace uses Ryoni and the shared bot model starts on Ryoni's default: **Ryoku Ember** while your plan includes it, otherwise **Ryoni Auto**. Existing model and access choices are kept.

**Harnesses** · A harness is the program that runs the agent. You can change it and its model in the middle of a chat. The next harness reads what was said so far and carries on. Your chats, shared notes, skills and connectors stay the same. **Settings → All harnesses** installs the others, shows how to sign in and sets what new chats use. Bots always run on Ryoni's own harness, so a bot's model list shows Ryoni models only. Bots saved on another harness moved to Ryoni once, kept their chats, notes, schedules and access, and say so in a line you can dismiss. Each one signs in with its own account. [little-coder](https://github.com/itayinbarr/little-coder) is for small models on your own computer, which you list in `~/.config/little-coder/models.json`. Goals run on Ryoni, with limits on turns, tokens, cost and time.

**OMP accounts** · OMP is optional. Turn it off in **Settings → All harnesses** and its Accounts, Settings and Memory pages leave Settings; Ryoni never starts it. If you use OMP, open **Settings → OMP accounts** and choose **Connect Ollama Cloud** to save a key in the active OMP profile, or **Browse providers** to choose another service. Ryoni checks that OMP can read the saved credential. If setup is interrupted, reopen this page and refresh providers. For environment-based access, set `OLLAMA_CLOUD_API_KEY` for the Ryoni engine. The Ollama CLI variable `OLLAMA_API_KEY` alone does not enable Ollama Cloud in OMP.

**Built-in Ryoni** · Open **Settings → Models** and save an OpenAI, Anthropic, Google, OpenRouter, Mistral or DeepSeek API key, sign in with a plan, or run a model on your own computer in **Settings → Local models**.

Press **Ctrl+N**, choose **Ryoni**, then pick a model. Plans, questions, approvals, streamed replies and usage appear in the chat. New installations use Ryoni by default. Change **New chats use** in **Settings → All harnesses**. The built-in harness keeps its own sessions and credentials. Keys are saved unencrypted in an owner-only file on the engine host. Cloud usage is billed by your provider.

- Ryoni starts code discovery with Prowl when available. It uses Ponytail for focused changes, Superpowers for planning, debugging, tests and verification, and Wayfinder for decisions that span sessions. **Settings → About → Prefer RTK** controls automatic summaries for common Git and test commands.
- With 32,768 tokens of conversation or fewer, which is common for models on your own computer, Ryoni loads skill guides and most desktop tools on demand, shortens long results and limits the history it sends when switching harnesses.
- For any other OpenAI-compatible endpoint, open **Settings → Providers → Add a provider → Custom server**. Paste the base URL, an optional API key, and **Fetch models** to fill the model list from the server's `/models` route, or type model IDs yourself.
- Ask for a parallel review to give up to three read-only subagents separate assignments. Each uses the selected model and counts toward provider usage. With approvals on, Ryoni asks before starting a batch. You can follow, steer or stop a reviewer in chat. The main chat saves the result. Individual reviewer transcripts stay in memory for the active session.

**Local models** · **Settings → Local models** downloads open models and runs them on your own computer, so the model reads your messages there and nowhere else.

- **Find models** suggests a few that suit your graphics card and memory, and searches Hugging Face for the rest. Each compression size shows whether it runs on the graphics card, shares with system memory, or is too big, and one is marked as the best for this computer. Downloads can be paused, go on after a restart, and are checked against their published checksum.
- **llama.cpp** runs GGUF models. Your first download installs it in the build for your card: CUDA, Vulkan, ROCm or the processor alone. A model loads with your first message and leaves memory after ten quiet minutes.
- **[Ollama](https://ollama.com)** is a second engine, with a library of its own to search. An Ollama that already runs on this computer is used as it is, with the models it has. Otherwise the first download from its library installs a copy that only Ryoni uses (about 1.8 GB).
- **Sign in to Ollama** adds the models on Ollama's servers. They stand in the model menu under **Ollama's cloud**, because Ollama's servers read those chats, not this computer. The sign-in opens ollama.com in your browser. Models on this computer need no account.
- **[Strata](https://github.com/Niko1221/Strata)** is a third engine you can install there. It runs large mixture-of-experts models across the graphics card, system memory and disk, from its own list of models. Its first start measures your card and takes a few minutes. Ryoni runs one of the three engines at a time.
- The switch on each model turns it on or off. Turning it on loads it. Turning it off frees its memory and takes it out of every model menu, and it stays off after a restart.
- Each model has its own conversation length, conversation memory, graphics card layers, sampling and, with llama.cpp, extra options. Leave them on automatic and Ryoni picks what fits the memory that is free. **Test** answers one question and shows the speed.
- Models already in LM Studio, the Hugging Face cache or a folder you add appear in the list. Ryoni uses those files and never deletes them. Its own are in `~/.local/share/ryoni-local`, which stays when Ryoni is removed.
- **Keep llama.cpp running** offers other apps an OpenAI-compatible address on `127.0.0.1` with its own key. If you already run LM Studio, vLLM or another server, add it under **A server you already run**: give its base URL, one model ID and the **Context window (tokens)** it was started with.
- In an SSH workspace all of this happens on the SSH host.

**Model pool** · Open **Settings → Providers** to put free and paid providers behind one model. Add free keys for Groq, Cerebras, Google AI Studio, NVIDIA, OpenRouter, Mistral, Codestral, Z.ai, Ollama Cloud or Cohere, or start with no key on Kilo Gateway. Then pick **Ryoni Free**, **Ryoni Auto** or **Ryoni Paid** in any chat. Each request goes to the first provider in your order that can take it. When one is rate limited, out of quota, down or refuses the request, the next one answers before anything reaches the chat. A provider that failed rests until its limit resets, then comes back. Rows show what each provider says is left, or Ryoni's own count when it says nothing. The pool also runs on `127.0.0.1` for other tools while Ryoni is open: copy the Claude Code command or the Pi `models.json` entry from the page. Keys stay in `pool.json` on this computer, readable only by you. **Ryoku Ember** is not in the pool. It works in Ryoni and Ryoku only, so other tools cannot reach it. While your plan includes it, new chats and bots on the default open on it. You can also choose it by name in any model menu. If Ryoni Auto or Paid has no provider at all and Ember is on, Ryoni answers with Ember.

**Projects** · The picker and sidebar look for a project icon, logo or other local image. Ryoni creates small thumbnails with FFmpeg or, for SVG files, `rsvg-convert`. Artwork is cached in memory for the current environment. Folders with no usable image keep a folder icon.

**GitHub** · Sign in with `gh auth login` on the machine running the engine. Open a project folder and choose **Issues**, **Pull requests** or **Project map** in the sidebar. Ryoni finds GitHub origins in the folder and its nested checkouts, including Git worktrees. Choose a folder on the map to preview open work in that subtree, then select either heading for the full list. Use the scope selector to return to all repositories. Choose a single repository to create an item. Refresh rescans the project.

A repository with multiple working copies appears once in combined results. You can choose the working copy when starting a chat. Discovery skips links, hidden directories, common generated and credential folders, and recursive scans of the filesystem root or your entire home directory. The view reports incomplete scans and GitHub search limits. Narrow your filters if one repository has over 1,000 matches.

**Ryoport** · Turn on **Settings → Ryoku → Ryoport integration**, then open **Ryoport** from the chat’s right panel. Switch between VMs, saved RyoSSH servers and local containers. Browsing the server list does not connect to a server. Review the target and command before checking an SSH port, opening a terminal or showing a resource in Ryoport. Agents can request the inventory, a port check or a connection. Each port check and connection needs your approval. Sign in through the terminal.

**Oni Vision** · Open **Vision** in the left rail, turn it on and say what you want done. Oni reads your screen, moves its own pointer and types while you watch. Stop is always on the screen, and touching the mouse takes over.

- **Four ways to help** · Drive uses the mouse and keyboard. Background works through an app's own buttons while you keep the mouse. Guide points and draws, and you click. Dry run shows every step and touches nothing.
- **The last press is yours** · Oni prepares a message, an order or a deletion and shows you the button. Let it press after a yes, or on its own for a plain send, in **Settings → Oni Vision → Safety**. Passwords and card numbers are never typed.
- **You choose who sees the screen** · With Ryoku Ember there is nothing to set up. Any connected model that reads pictures works too, and one on your own computer keeps the screen there. A new provider gets nothing until you allow it. Limit Oni to one app, or keep password managers hidden, which is the default.
- **Live voice** · Press **Live** in the ask box and just talk. Oni listens, works and answers until you say "stop listening". Your voice is turned into text on your computer.
- **Ask from anywhere** · Give the ask box a shortcut in its settings, or bind `ryoni --oni-vision`, `ryoni --oni-vision-stop` and `ryoni --oni-vision-talk` in your compositor. Hold the talk key while you speak and let go to start.
- **Desktops** · Ryoku, Hyprland, niri, Sway, other compositors with wlroots protocols, and X11. GNOME and KDE on Wayland are not supported yet. [What each part needs](docs/ONI-VISION.md#desktops)

**Oni Helper** · Install the [selection assistant](https://github.com/Ryoku-dev/oni-helper) to ask questions from other apps. Open **Settings → Oni Helper** to turn it on, control automatic browser suggestions and choose its default model. With Ryoku Ember, Oni uses Ember from your Ryoku Account with no setup. You can pick any Ryoni, Pi or OMP model instead. Your chat and bot defaults stay the same. After you update Ryoni, quit it and open it once: that also updates an older Oni Helper, which cannot do it by itself. Enabling browser selections sets up the signed Ryoku extension in supported browsers. Restart the browser and allow selections in the Ryoku menu when prompted. Press **Super + Alt + Space** to ask about selected text or type a new question. Only a submitted question or action sends context to the selected provider.

Open [Settings → Agent Vault](docs/AGENT-VAULT.md) to connect Composio apps, set up a fixed HTTPS service or give a project tool access to one API route. Keep credentials encrypted locally or use an Infisical session for managed services. Project secrets use the bundled Varlock proxy. Each agent action requires your approval.

In a project chat, type `/skill:ponytail` for a small, focused change, `/skill:ryoni-debug` to investigate a failure or `/skill:ryoni-review` to review a diff. Manage the [starter skills](docs/RELEASE.md#included-skills) in **Settings → Skills**.

**Doctor** · On a Ryoku desktop, Ryoni comes with Doctor, a bot that repairs it. **Ask Doctor** under **System check in Ryoku Settings**, or `ryoku doctor --ask`, opens a chat with what is wrong. Doctor uses the model you chose for bots. It asks before each repair, and your password goes straight to the repair, never to the model. Delete Doctor and it stays gone until you ask for it again.

**Settings** · Once Ryoku Settings can be asked, Ryoni comes with the Settings bot. Say what should be different and it finds the setting. You see each change on a card and it is made only after you allow it. The bot has the tools of Ryoku Settings and nothing else, whatever access you give your other bots. Delete it and it stays gone.

New workspaces start with Controller. The chat above, [example teams](docs/teams.png) and dashboard below use sample data. No accounts, conversations or usage history come with the app.

![Ryoni dashboard with sample usage enabled](docs/dashboard.png)

[Downloads](https://github.com/Ryoku-dev/ryoni/releases/latest) · [Build and release guide](docs/RELEASE.md) · [License](LICENSE) · [Credits](desktop/licenses/README.md)
