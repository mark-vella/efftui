#!/usr/bin/env bash
# Rebuilds Bun 1.4.2 from source against a local, optionally modified, WebKit checkout. See ../RELINK.md.
set -euo pipefail

bun_commit=744846f844374847c902b5e7fd59b4342a51ef99
webkit_commit=2e2aa2290fac856d6f451ceacb58f7f5b44dd057
image=${EFFTUI_BUN_REBUILD_IMAGE:-efftui-bun-rebuild:1.4.2}

if [ $# -lt 2 ]; then
  echo "usage: $0 <bun-checkout> <webkit-checkout> [webkit-patch ...]" >&2
  exit 2
fi

here=$(cd "$(dirname "$0")" && pwd)

checkout() {
  mkdir -p "$1"
  [ -e "$1/.git" ] || git -C "$1" init -q
  git -C "$1" cat-file -e "$3^{commit}" 2>/dev/null || git -C "$1" fetch --depth 1 "$2" "$3"
  git -C "$1" checkout -q --detach "$3"
  [ "$(git -C "$1" rev-parse HEAD)" = "$3" ]
}

checkout "$1" https://github.com/oven-sh/bun.git "$bun_commit"
checkout "$2" https://github.com/oven-sh/WebKit.git "$webkit_commit"

bun_dir=$(cd "$1" && pwd)
webkit_dir=$(cd "$2" && pwd)
shift 2

for patch in "$@"; do
  patch=$(cd "$(dirname "$patch")" && pwd)/$(basename "$patch")
  if git -C "$webkit_dir" apply --reverse --check "$patch" 2>/dev/null; then
    echo "already applied: $patch"
  else
    git -C "$webkit_dir" apply "$patch"
  fi
done

docker image inspect "$image" >/dev/null 2>&1 || docker build -t "$image" "$here"
mkdir -p "$bun_dir/vendor/WebKit"

docker run --rm ${EFFTUI_DOCKER_RUN_ARGS:-} \
  -v "$bun_dir:/work/bun" -v "$webkit_dir:/work/bun/vendor/WebKit" \
  -e HOST_IDS="$(id -u):$(id -g)" "$image" bash -euo pipefail -c '
    trap "chown -R \$HOST_IDS /work/bun" EXIT
    git config --global --add safe.directory "*"
    bun sync-webkit-source
    bun install --frozen-lockfile
    bun run build:release:local
    echo "revision: $(build/release-local/bun --revision)"'

echo "built: $bun_dir/build/release-local/bun"
