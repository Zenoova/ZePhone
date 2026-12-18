#!/usr/bin/env bash
# Builds Baresip from source WITH Opus and G.722 (the Homebrew bottle only ships G.711),
# into .baresip-build/install, then prepares the sidecar from it.
#
#   brew install cmake pkgconf opus spandsp libre   # libre = the version Baresip is built against
#   scripts/build-baresip.sh [baresip-tag]          # default: the version of the installed libre
#
# Licences: Opus is BSD-3-Clause; spandsp (used for G.722) is LGPL-2.1 and is linked dynamically
# (bundled as a separate dylib, licence text shipped in Resources/engine/licenses).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BREW="$(brew --prefix)"
TAG="${1:-v$(brew list --versions libre | awk '{print $2}')}"
WORK="$ROOT/.baresip-build"
SRC="$WORK/baresip"
PREFIX="$WORK/install"

for tool in cmake pkgconf; do
  command -v "$tool" >/dev/null || { echo "missing $tool (brew install $tool)" >&2; exit 1; }
done
[[ -d "$BREW/opt/opus" ]] || { echo "missing opus (brew install opus)" >&2; exit 1; }
[[ -d "$BREW/opt/spandsp" ]] || echo "note: spandsp not installed, G.722 will be skipped (brew install spandsp)"

mkdir -p "$WORK"
# Baresip must be the version of the libre that is installed (Homebrew moves it from one day to the next, and two runners can have two
# versions). A source folder that was kept from another version (the CI cache) is thrown away with what was built from it: building it
# against the wrong libre fails ("re.h not found").
if [[ -d "$SRC" && "$(git -C "$SRC" describe --tags --exact-match 2>/dev/null || true)" != "$TAG" ]]; then
  echo "The kept Baresip source is not $TAG: starting again."
  rm -rf "$SRC" "$WORK/build" "$PREFIX"
fi
if [[ ! -d "$SRC" ]]; then
  git clone --depth 1 --branch "$TAG" https://github.com/baresip/baresip.git "$SRC"
fi

# The vumeter module reports audio levels (VU_TX_REPORT / VU_RX_REPORT, used by the call-screen
# animation) every 500 ms, which is too coarse for a lively display: report every 60 ms instead.
# (Idempotent. Baresip is BSD-licensed; this one-line change is the only modification.)
sed -i.bak 's/tmr_start(&st->tmr, 500,/tmr_start(\&st->tmr, 60,/' "$SRC/modules/vumeter/vumeter.c"
rm -f "$SRC/modules/vumeter/vumeter.c.bak"
grep -c 'tmr_start(&st->tmr, 60,' "$SRC/modules/vumeter/vumeter.c" | grep -qx 2 || { echo "vumeter patch not applied" >&2; exit 1; }

# The jitter buffer counts what it does (packets late, lost, overflowing, its delay...) only in debug builds
# (`#ifndef RELEASE`). The call statistics window needs these numbers, and counting costs a few additions under a
# lock the buffer already takes: keep them in the release build. (Idempotent; the second one-line change to Baresip.)
sed -i.bak 's/^#ifndef RELEASE$/#if 1 \/* ZePhone: jitter buffer statistics in release builds *\//' "$SRC/src/jbuf.c"
rm -f "$SRC/src/jbuf.c.bak"
grep -q 'ZePhone: jitter buffer statistics' "$SRC/src/jbuf.c" || { echo "jbuf patch not applied" >&2; exit 1; }

# zeaudio (scripts/baresip-modules/zeaudio): ZePhone's own audio filter — incoming/outgoing gain and local
# call recording. It is built out of tree through Baresip's APP_MODULES hook.
cmake -S "$SRC" -B "$WORK/build" -DCMAKE_BUILD_TYPE=Release -DCMAKE_PREFIX_PATH="$BREW" \
  -DCMAKE_INSTALL_PREFIX="$PREFIX" -DSTATIC=OFF \
  -DAPP_MODULES=zeaudio -DAPP_MODULES_DIR="$ROOT/scripts/baresip-modules"
cmake --build "$WORK/build" -j"$(sysctl -n hw.ncpu)"
cmake --install "$WORK/build"
cp "$SRC/LICENSE" "$PREFIX/LICENSE"   # BSD-3-Clause, shipped with the bundle

echo "Built: $PREFIX"
ls "$PREFIX/lib/baresip/modules" | grep -E '^(opus|g722|vumeter|zeaudio)\.so$' || true
BARESIP_PREFIX="$PREFIX" "$ROOT/scripts/prepare-baresip.sh" --force
