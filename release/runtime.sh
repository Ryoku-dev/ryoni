#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $(uname -sm) = "Linux x86_64" ]]
out="$PWD/out/runtime"
mkdir -p "$out"
stage="$(mktemp -d)"
trap 'rm -rf -- "$stage"' EXIT
# Frozen upstream installer. Its signed manifest authenticates the selected binary.
echo "fc53d509a7b3a937c249646c62f2aa17d9e80f4bd8c3ca941e317c7a784b4623  release/omp-install.sh" | sha256sum -c -
PI_INSTALL_DIR="$out" PI_BUILD_URL=https://build.stencil.so sh release/omp-install.sh --binary --ref v19.5.1
# Prowl checks its embedded Git revision when comparing versions.
revision=d2df50e6371946313d8ff38a335fefcfd6c83d91
git init --quiet "$stage/prowl"
(
  cd "$stage/prowl"
  git fetch --quiet --no-tags --depth=1 https://github.com/neur0map/prowl-engine.git "$revision"
  git checkout --quiet --detach "$revision"
  git ls-files -z | LC_ALL=C sort -z | xargs -0 sha256sum -- > "$stage/prowl-files.sha256"
  echo "b9754b15a3e1396f3e03bd55eafa02e6f7660427cacd700612ac740cf6e4c360  $stage/prowl-files.sha256" | sha256sum -c -
)
cmp "$stage/prowl/LICENSE" desktop/licenses/prowl.txt
install -m644 "$stage/prowl/NOTICE.md" "$out/prowl-NOTICE.md"
CGO_ENABLED=1 go -C "$stage/prowl" build -buildvcs=true -p 4 -mod=readonly -tags sqlite_fts5,netgo,osusergo -trimpath \
  -ldflags "-s -w -X main.commit=$revision -X main.managedBy=Ryoni -linkmode external -extldflags '-static'" \
  -o "$out/prowl" ./cmd/prowl
go version -m "$out/prowl" | grep -F "vcs.revision=$revision"
ln -sf prowl "$out/prowl-agent"
# Oni Helper, built, with the installer files Settings › Oni Helper runs.
oni=${RYONI_ONI_REVISION:-1c39672ba359e260b1802ae089c77a2815a689c3}
[[ $oni =~ ^[a-f0-9]{40}$ ]]
git init --quiet "$stage/oni"
git -C "$stage/oni" fetch --quiet --no-tags --depth=1 https://github.com/Ryoku-dev/oni-helper.git "$oni"
git -C "$stage/oni" checkout --quiet --detach "$oni"
rm -rf -- "$out/oni-helper"
mkdir -p "$out/oni-helper/bin" "$out/oni-helper/browser"
go -C "$stage/oni" build -buildvcs=true -mod=readonly -trimpath -ldflags "-s -w" -o "$out/oni-helper/bin/oni-helper" ./cmd/oni-helper
go version -m "$out/oni-helper/bin/oni-helper" | grep -F "vcs.revision=$oni"
# Older installers do not record or support revision-based updates.
if [[ $("$out/oni-helper/bin/oni-helper" version 2>/dev/null) == "$oni" ]]; then
  printf '%s\n' "$oni" > "$out/oni-helper/REVISION"
fi
cp -a "$stage/oni"/{install.sh,uninstall.sh,LICENSE,packaging,ui} "$out/oni-helper/"
cp -a "$stage/oni/browser"/{register.py,manifest.chromium.json,manifest.firefox.json,src,packages} "$out/oni-helper/browser/"
rm -rf -- "$out/oni-helper/ui/tests"
# Oni Vision's hands and overlay, and the licences of what they link.
CGO_ENABLED=0 go -C vision build -buildvcs=false -mod=readonly -trimpath -ldflags "-s -w" -o "$out/oni-vision" .
{
  printf 'Go\n\n'
  # Arch and other distro packages keep the licence beside the package rather than in GOROOT.
  goLicense="$(go env GOROOT)/LICENSE"
  [[ -f $goLicense ]] || goLicense="$(dirname "$(command -v go)")/../share/licenses/go/LICENSE"
  cat "$goLicense"
  go -C vision list -deps -f '{{with .Module}}{{if not .Main}}{{.Path}} {{.Version}} {{.Dir}}{{end}}{{end}}' . | sort -u |
    while read -r module version folder; do
      printf '\n\n%s %s\n\n' "$module" "$version"
      cat "$folder"/LICENSE*
    done
} > "$out/oni-vision-LICENSES.txt"
curl --proto '=https' --proto-redir '=https' -fsSL --retry 3 \
  https://github.com/rtk-ai/rtk/releases/download/v1.3.0/rtk-oss-x86_64-unknown-linux-musl.tar.gz -o "$stage/rtk.tar.gz"
echo "e24a74d05cc66fe7e4eaa31421198314bbb68ad434570141808c58ee2bf4035a  $stage/rtk.tar.gz" | sha256sum -c -
tar -xzf "$stage/rtk.tar.gz" -C "$stage" rtk LICENSE
cmp "$stage/LICENSE" desktop/licenses/rtk.txt
install -m755 "$stage/rtk" "$out/rtk"
curl -fsSL --retry 3 https://registry.npmjs.org/node-linux-x64/-/node-linux-x64-24.24.0.tgz -o "$stage/node.tgz"
[[ $(openssl dgst -sha512 -binary "$stage/node.tgz" | openssl base64 -A) == xYN4A7XAcYxmqIBttSk7fqc+bJzsZoID7vOkRt0Q15P21Sjc9NdoOQWk94YYs8LQNaCUhN7P0Kz0quC7Q6+/TA== ]]
tar -xzf "$stage/node.tgz" -C "$stage" package/bin/node package/LICENSE
install -m755 "$stage/package/bin/node" "$out/node"
install -m644 "$stage/package/LICENSE" "$out/node-LICENSE"
node desktop/node_modules/electron/install.js
"$out/node" --version
"$out/prowl" --version
"$out/rtk" --version
"$out/omp" --version
