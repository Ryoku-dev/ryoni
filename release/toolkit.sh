#!/usr/bin/env bash
# Probe the packaged SDK and the installed OMP runtime offline.
# The isolated shells expand their own profile variables.
# shellcheck disable=SC2016
set -euo pipefail
app=$(realpath -- "$1")
work=$2
# Import from the installed tree, including the SDK's hidden provider manifest.
(
  cd "$app/engine/dist"
  [[ ! -e ../node_modules/.bin/pi ]]
  env -i HOME="$HOME" PATH=/usr/bin:/bin "$app/runtime/node" --input-type=module <<'JS'
import assert from "node:assert/strict";
import { ModelRuntime, createAgentSession, loadSkills } from "@earendil-works/pi-coding-agent";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
const catalog = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, refreshOnCreate: false });
assert.equal(typeof createAgentSession, "function");
assert.ok(catalog.getModels("openai").length > 0);
const native = loadSkills({ cwd: process.cwd(), includeDefaults: false, skillPaths: ["../skills-native"] });
assert.deepEqual(native.diagnostics, []);
assert.deepEqual(native.skills.map(skill => skill.name).sort(), [
  "ponytail", "superpowers", "systematic-debugging", "test-driven-development", "verification-before-completion", "wayfinder",
]);
JS
)
cd "$work/example"
git init -q
touch "sample file.txt"
env -i HOME="$HOME" LANG=C.UTF-8 PATH=/usr/bin:/bin OPENAI_API_KEY=unused-offline \
  bash -euc '
    source "$(dirname "$0")/runtime.sh"
    [[ $(command -v rtk) == "$RYONI_RTK" && $RTK_DB_PATH == "$HOME/.local/share/ryoni/rtk/history.db" ]]
    [[ $RTK_TELEMETRY_DISABLED == 1 && $RTK_RECALL == 0 && $RTK_TEE == 0 ]]
    timeout 30 omp --mode rpc-ui --no-session --no-title --offline --model openai/gpt-4o-mini
  ' "$app/bin/ryoku-ryoni" > "$work/omp.jsonl" <<'RPC'
{"id":"menu","type":"get_available_commands"}
{"id":"shell","type":"bash","command":"command -v rtk && rtk --version && rtk git status"}
RPC
jq -se --arg binary "$app/runtime/rtk" --arg preset "$(cut -d' ' -f2- "$app/skills/preset")" '
  any(.[]; .id == "menu" and .success and
    ([.data.commands[] | select(.source == "skill") | .name] | sort) ==
    ($preset | [splits("\\s+") | "skill:" + .] | sort))
  and any(.[]; .id == "shell" and .success and .data.exitCode == 0 and
    (.data.output | contains($binary) and contains("rtk 1.3.0") and contains("sample file.txt")))' "$work/omp.jsonl"
RTK_DB_PATH="$HOME/.local/share/ryoni/rtk/history.db" "$app/runtime/rtk" gain --format json | jq -e '.summary.total_commands == 1'
[[ ! -e "$HOME/.omp/agent/extensions/rtk.ts" && ! -e "$HOME/.local/bin/rtk" ]]

# A custom profile, or a pre-profile Ryoni workspace, keeps its own skill library.
other="$work/another user"
mkdir "$other"
env -i HOME="$other" PATH=/usr/bin:/bin OMP_PROFILE=mine bash -euc '
  source "$(dirname "$0")/runtime.sh"
  [[ $OMP_PROFILE == mine && ! -e "$HOME/.omp" ]]
' "$app/bin/ryoku-ryoni"
mkdir -p "$other/.local/state/ryoku/ryoni-engine"
touch "$other/.local/state/ryoku/ryoni-engine/workspace.json"
env -i HOME="$other" PATH=/usr/bin:/bin bash -euc '
  source "$(dirname "$0")/runtime.sh"
  [[ ! -v OMP_PROFILE && ! -e "$HOME/.omp" ]]
' "$app/bin/ryoku-ryoni"
# Oni Vision is on the PATH the runtime hands a task, from the install, not from anywhere else.
env -i HOME="$HOME" PATH=/usr/bin:/bin bash -euc '
  source "$(dirname "$0")/runtime.sh"
  [[ $(command -v oni-vision) == "$RYONI_ROOT/runtime/oni-vision" ]]
' "$app/bin/ryoku-ryoni"
# With no desktop to draw on the overlay ends in one plain line, not a hang and not a crash.
rc=0
timeout 10 env -i HOME="$HOME" PATH=/usr/bin:/bin "$app/runtime/oni-vision" overlay </dev/null >"$work/overlay.jsonl" 2>/dev/null || rc=$?
[[ $rc == 1 ]] || { echo "overlay without a desktop exited $rc"; exit 1; }
[[ $(wc -l <"$work/overlay.jsonl") == 1 ]]
jq -e '.event == "failed" and (.why | type == "string" and length > 0)' "$work/overlay.jsonl"
# Oni Vision must start with nothing but itself and say what it finds, also without a desktop.
env -i HOME="$HOME" PATH=/usr/bin:/bin "$app/runtime/oni-vision" check | jq -e '.parts | map(.id) | index("overlay") and index("screen")'
echo "OMP skill commands, bundled RTK, Oni Vision and custom profiles passed."
