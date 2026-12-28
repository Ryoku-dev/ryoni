# Ryoni release plan

The desktop and its local engine ship together from this repository. The first public desktop release is **v0.1.0** for x86-64 Linux. Preserve the old project's history and downloads. Use the separate tag series `ryoni-vX.Y.Z` so existing tags keep their meaning.

## What reaches a machine

- Bundle the Electron app, Node runtime, engine with the built-in Ryoni harness, Prowl, RTK OSS, OMP from its official binary installer, the optional user service, icons, notices and the starter skills. Claude Code, Codex, OpenCode, the standalone Pi CLI and little-coder stay out of the package: **Settings → Harnesses** installs them with npm into `~/.local` when the user asks. Git, FFmpeg, the system desktop libraries and file handlers are host dependencies. Browser control, provider accounts and third-party connectors need their own configuration.
- A new workspace starts with Controller, no assigned work, no scheduled runs and no saved credentials. Offer a short tour and a choice of manual or automatic OMP updates. Only an explicit connection should enable a provider. Preserve existing profiles on upgrade.
- Include only the reviewed [starter preset](../skills/preset) and the separate [built-in Ryoni preset](../engine/skills-native/preset). Never copy a developer home, OMP sessions, memories, account state, personal skills, project history, local builds or credentials. Generate example images from isolated sample data. Real dashboards reflect local usage.
- Ryoku Settings uses a versioned Arch package and SHA-256 sidecar from the latest release through Installed apps → Ryoku apps. Pacman owns the launcher, icon and binaries. Updates and removal use the same package path. The Hyperion integration has a separate delivery cycle.
- Other Linux users run the installer for the current user. Verify the archive before activation, register the launcher, and leave conversations and settings intact on removal. Updates replace application files independently of personal data.

## Release gates

1. Export the reviewed desktop, engine and native sources. Audit tracked files, dependency licenses, screenshots and the final package. Run type checks, tests and a clean build.
2. Test with an isolated home. Inspect onboarding, About, launcher discovery and an empty dashboard. Exercise installation, updates and removal, including a bad checksum. Verify the Hub release contract independently.
3. Push development changes to `unstable-dev` for a prerelease. Only the approved release train advances `main`. Each publish run reserves one version. Re-running the same commit reuses it. After patch 30 advance the minor and reset the patch. After minor 100 and patch 30 advance the major and reset both. Build the version into About, the archive and the Arch package.
4. Publish only complete, checksummed builds. Download the public release, recheck its contents and launch it. If a release fails, retain the last working download, repair and retry. For rollback, select a previously verified release and restore that build while preserving user state.

## Linux requirements

The desktop targets glibc-based Linux on x86-64 with a graphical session, GTK 3, NSS, ALSA, Mesa, CUPS libraries, libnotify, X11 or Wayland support and sandboxed Electron. The installer checks for Bash, coreutils, gzip, tar, flock, curl, OpenSSL, Git, FFmpeg including ffprobe, GIO and xdg-utils. On systems that restrict user namespaces, allow Electron's sandbox through your distribution's supported setup. Ryoku Settings uses the Arch package on pacman systems. An SSH environment, local Chromium, GitHub CLI, speech models and a systemd user session are optional for their respective features. Oni Vision uses `grim` and `wtype` on Wayland, and `tesseract` with a language pack to read words in pictures.

The script installs under `$XDG_DATA_HOME/ryoni` (normally `~/.local/share/ryoni`) with links in `~/.local/bin`. An existing launcher owned by a different installation is left alone. Use one installation method per machine. Workspace and desktop state live under `$XDG_STATE_HOME/ryoku`. A fresh profile uses `~/.omp/profiles/ryoni/agent`. Explicit OMP profile variables and existing Ryoni workspaces keep their current OMP configuration. A local OMP installation may discover the recipient's own skills, project context or credentials. File access depends on the permissions granted to the local process. Review access before running a task.

### Desktop updates

Every push to `main` publishes a stable release and every push to `unstable-dev` a GitHub prerelease. A copy updates from the branch it was built from, and Ryoku's unstable channel installs the prereleases.

Per-user and Hub installations check GitHub at startup when due and while open. Stable builds check daily and `unstable-dev` builds check hourly. Failed checks retry on the next 15-minute tick. **Settings → About** has a manual check and a switch for automatic checks. Turning checks back on runs one immediately. The app checks for its own release independently of the OMP update preference. Downloading, installing and restarting require user action. A development checkout can check the published version manually and stays under source control.

If the GitHub API is unavailable or rate-limited, Ryoni checks GitHub's latest stable release link or the prerelease badges on the public releases page. It requests the file size and the matching `.sha256` file from the same release tag. A check never downloads the package itself.

For per-user installs, **Download** fetches the Linux archive for the exact release tag. Ryoni checks the file size and SHA-256 digest before offering **Install and restart**. Choosing **Later** keeps the verified file for the next check. The installer bundled with the running copy checks the digest again, confirms the expected version and launcher ownership, and switches the active release. It keeps one previous release until the next upgrade or removal.

For Hub installs under `/opt/ryoni`, **Update and restart** uses the Installed apps helper through the desktop authorization prompt. If the helper is unavailable, use the system package manager. Update requests always apply to the local desktop, including when an SSH environment is open.

A local frontend for a Hub installation can link `update-owner` in its root to `/opt/ryoni`. It must use the package’s Electron directory and an identical `desktop/package.json`. Ryoni checks the engine and installed version in the Hub package, then restarts through the local launcher. That launcher must select a matching frontend or hand off to the packaged app when the version changes. Unmanaged bundles keep **View release**.

Finish active chats, bot runs, approvals and machine operations before restarting. Ryoni checks for work again after installation. If something started in the meantime, wait for it to finish and choose **Restart Ryoni**. An active user service restarts with the updated engine.

### Launcher conflicts

The v0.1.1 per-user installer creates `~/.local/bin/ryoni` and `~/.local/bin/ryoku-ryoni` pointing to `~/.local/share/ryoni/app/bin/ryoku-ryoni` by default. A third link, `ryoku-ryoni-engine`, starts the local engine. The installer checks all three before it changes the active release.

If the installer says a launcher would be overwritten, keep it in place. These commands only inspect the current paths.

```sh
printf 'Data directory is %s\n' "${XDG_DATA_HOME:-$HOME/.local/share}"
ls -l "$HOME/.local/bin/ryoni" "$HOME/.local/bin/ryoku-ryoni" "$HOME/.local/bin/ryoku-ryoni-engine"
readlink -e "$HOME/.local/bin/ryoni"
```

For an install made with the default data directory, retry with `env -u XDG_DATA_HOME bash ryoni-install.sh`. For a custom location, set `XDG_DATA_HOME` to the original **parent** of the `ryoni` directory. Use the latest installer from the README. Versions through v0.1.3 compared the link text literally, so even an extra slash could trigger the warning.

If the path points to another installation, update through its original installer or Ryoku Settings. If ownership is unclear or the link is broken, stop and report the installer version and redacted paths. Keep the original launcher and workspace intact.

### Included skills

| Skill | Purpose |
| --- | --- |
| [Ponytail](../skills/ponytail/SKILL.md) | Make the smallest complete change and verify it. Try `/skill:ponytail full`. |
| [Debug](../skills/ryoni-debug/SKILL.md) | Reproduce a failure, trace its cause and test the fix. |
| [Review](../skills/ryoni-review/SKILL.md) | Check a diff or release for regressions and upgrade risks. |
| [Project tour](../skills/ryoni-project-tour/SKILL.md) | Find entry points and tests with Prowl. |
| [Plan work](../skills/ryoni-plan-work/SKILL.md) | Assign clear deliverables and verify completed tasks. |
| [File care](../skills/ryoni-file-care/SKILL.md) | Process original attachments and preserve source files. |
| [Lead work](../skills/ryoni-lead-work/SKILL.md) | Split work between agents, hand it to a bot and check the result. |
| [Conversations](../skills/ryoni-conversations/SKILL.md) | Find, read, message and tidy other chats. |
| [Browser](../skills/ryoni-browser/SKILL.md) | Work in the browser beside the chat and act on element notes. |
| [Show results](../skills/ryoni-show-results/SKILL.md) | Put charts, pages, audio and files in the conversation. |
| [Ask for a secret](../skills/ryoni-ask-secret/SKILL.md) | Request a password or key in a private card. |
| [CI failure](../skills/ci-failure-triage/SKILL.md) | Tell a real failure from a flaky check or broken infrastructure. |
| [Dependencies](../skills/dependency-upgrade/SKILL.md) | Upgrade packages one group at a time. |
| [Issue triage](../skills/issue-triage/SKILL.md) | Propose labels and duplicates, and ask for missing details. |
| [Release notes](../skills/release-notes-style/SKILL.md) | Write new, fixed and changed for users. |
| [Release readiness](../skills/release-readiness/SKILL.md) | List what blocks a release. |
| [Security](../skills/security-checklist/SKILL.md) | Check a change for leaked secrets, injection and unsafe defaults. |
| [Spec](../skills/spec-format/SKILL.md) | Turn a discussion into one page. |
| [Status brief](../skills/status-brief/SKILL.md) | Say what changed, what is blocked and what needs a decision. |
| [Feedback themes](../skills/feedback-themes/SKILL.md) | Group feedback with counts and quotes. |
| [Incident timeline](../skills/incident-timeline/SKILL.md) | Keep a timeline, then draft the write-up. |

Type `/skill:` in a project chat to choose a skill. **Settings → Skills → Preinstalled** lets you edit your local copy, see changes, restore a revision or exclude a skill. OMP's bundled agents have a separate filter. Restricted bot sessions keep their own instructions and permissions.

The launcher adds each batch once to the Ryoni-managed OMP profile. Upgrading an earlier profile adds only the batches it does not have. Skills already installed keep their text. Edits, deletions and existing same-name folders survive. Explicit custom profiles and workspaces using the original shared profile keep their own setup. The build checks the file list and the digest of the unchanged [Ponytail snapshot](https://github.com/DietrichGebert/ponytail/tree/542ac6b59d2a178360218b27d3a4cd438fcea19e/skills/ponytail). The optional sample dashboard exists only in memory.

The built-in Ryoni harness has an independent set of Markdown guides. It uses Ponytail and compact adaptations of Superpowers and Wayfinder, including systematic debugging, test-driven development and verification. Matching user skills take precedence. The local and SSH engines carry the same guides and [license notices](../desktop/licenses/README.md). No additional plugin scripts or shell hooks are installed.

After staging, run `out/runtime/node release/ryoni-smoke.mjs out/ryoni` to exercise the packaged engine with a disposable profile, a 4,096-token loopback model fixture and two read-only reviewers. The installer smoke test runs it against the installed copy too.

### Shorter command output

Ryoni bundles [RTK OSS v1.3.0](https://github.com/rtk-ai/rtk/releases/tag/v1.3.0) from the upstream Linux musl archive and checks its SHA-256 digest and license. It updates with Ryoni. There is no global shell hook. OMP keeps its native shell minimizer and approval settings.

**Settings → About → Prefer RTK** is on by default. The built-in Ryoni harness wraps simple Git summaries and common test commands before the approval prompt. It leaves exact formats, pipelines and compound commands alone. Prefix a command with `command` for raw output, for example `command git status`. Other harnesses receive a suggestion in new sessions. Turning off the preference stops automatic wrapping and removes the suggestion from new sessions. RTK stays available for explicit use.

Ryoni disables RTK telemetry and output recovery. Command history and estimates live in `$XDG_DATA_HOME/ryoni/rtk/history.db` (by default `~/.local/share/ryoni/rtk/history.db`). About shows RTK's estimate once a command has run. It measures filtered output. It cannot predict a provider's bill or the extra savings over OMP's own minimizer.

### Builds

Use Node 24+, npm, Go 1.26.4+, a C/C++ toolchain with static glibc, librsvg, desktop-file-utils, jq and the dependencies above. From the project root run these commands.

```sh
npm ci --prefix desktop
npm ci --prefix engine --ignore-scripts --omit=dev
bash release/runtime.sh
PATH="$PWD/out/runtime:$PATH" npm test --prefix desktop
(cd desktop && node --test --test-concurrency=2 *-ui.test.mjs)
npm run build --prefix desktop
bash release/stage.sh
bash release/smoke.sh
bash release/upgrade.sh
# On Arch with base-devel, as an unprivileged user
bash release/arch.sh
bash release/smoke-arch.sh
```

The desktop journeys use Xvfb and the local Electron build. They exercise the renderer with disposable profiles, including compact windows and both color palettes in light and dark modes. Set `RYONI_CHROMIUM=/usr/bin/chromium` for either package smoke test to check browser keyboard control with a real browser on a local page.

Run the per-user installer tests in a clean Linux environment without an existing Hub installation of Ryoni. On a Ryoku workstation the installer deliberately directs updates to Hub. A clean environment also keeps desktop-only workers such as Doctor out of the initial workspace fixture.

The engine lockfile pins the Pi SDK. The build installs production dependencies with lifecycle scripts disabled in a temporary directory and packs the runtime files, including provider metadata and notices. Local releases and SSH workspaces use the same checksummed payload. An SSH host needs Node 22.19 or newer, or support for automatic Node setup. The app does not install the standalone Pi command as part of this process.

The unsigned local Arch package and Linux archive in `out/` each have a SHA-256 sidecar. Hub validates the tag, package identity, architecture and hash. Download only from this repository. To test a specific build use `bash install.sh --archive out/ryoni-linux-x86_64.tar.gz`.

The upgrade test downloads the pinned v0.1.1 installer and archive, verifies both, and runs in a disposable home with default data paths. It checks that a different data directory blocks the update, then upgrades the original install and verifies the launcher, engine, unsent draft and edited skill. The smoke test also checks relative links, pinned links and conflicting launchers. For a run using cached downloads, set `RYONI_V011_DIR` to a directory containing the original `install.sh` and `ryoni-linux-x86_64.tar.gz`. Both installer tests accept a candidate archive path as their first argument.

The push-only [desktop workflow](../.github/workflows/desktop-release.yml) counts pushes from run 2, the first release build. Retries of a failed run keep its number. A failed push that is never retried leaves a gap. Keep this workflow identity stable. The build stamps the manifests in CI, so the source baseline stays at 0.1.0 without another version commit. Release assets and About are authoritative for installed versions.

`release/runtime.sh` also builds `oni-vision` from [`vision/`](ONI-VISION.md), one static Go program without cgo, and gathers its licenses. Its tests are `go -C vision test ./...`.

[Prowl Engine v0.19.2](https://github.com/neur0map/prowl-engine/tree/d2df50e6371946313d8ff38a335fefcfd6c83d91) is statically built for compatibility with Ubuntu 24.04. The build checks the pinned source files against a SHA-256 digest and verifies the Git revision embedded in the executable. Ryoni manages this copy. The installer test looks up a symbol without project setup and verifies that the dashboard discovers the indexed project.

The bundled OMP v19.5.1 comes from the [official installer](https://omp.sh/install), saved as [an unchanged snapshot](../release/omp-install.sh). Its signed manifest and checksums are verified before activation. The default is manual. Automatic checks run on startup and daily while the desktop is open. An update is staged in a user-owned directory and applied to future sessions. System OMP installations remain untouched. Refresh the reviewed installer hash and runtime pins together when changing the build baseline. Node v24.24.0 is digest-pinned. The desktop lockfile pins Electron. The included [Ryoku appearance adapter](../native) comes from the Ryoku desktop's Lithic Go library.
