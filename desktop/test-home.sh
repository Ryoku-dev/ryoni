#!/bin/sh
# One throwaway engine home for every test bundle. The engine resolves its folders when a module loads,
# so a suite started without this writes chats, pictures and approvals into the owner's real state.
# HOME is empty too: the engine brings in the sign-ins Pi keeps there, and a test must never hold a real one.
T=$(mktemp -d "${TMPDIR:-/tmp}/ryoni-test-home-XXXXXX") || exit 1
trap 'rm -rf "$T"' EXIT INT TERM
mkdir "$T/home" || exit 1
HOME="$T/home" RYONI_ENGINE_HOME="$T" XDG_STATE_HOME="$T" XDG_RUNTIME_DIR="$T" "$@"
