#!/usr/bin/env bash
# Writes the sources Bun 1.4.2's build fetches for efftui's targets, verified, into one directory. Never uploads.
set -euo pipefail
export LC_ALL=C

if [ $# -ne 1 ]; then
  echo "usage: $0 <output-directory>" >&2
  exit 2
fi

mkdir -p "$1/.git-cache" "$1/crates"
out=$(cd "$1" && pwd)

fail() {
  echo "FAILED: $*" >&2
  exit 1
}

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi
}

matches() {
  [ "$(sha256 "$1" | cut -d' ' -f1)" = "$2" ]
}

git_source() {
  local repo=$out/.git-cache/$1 tarball=$out/$1-$3.tar.gz
  [ -f "$tarball" ] && return
  [ -d "$repo" ] || git init -q --bare "$repo"
  git -C "$repo" cat-file -e "$3^{commit}" 2>/dev/null || git -C "$repo" fetch -q --depth 1 "$2" "$3" </dev/null
  git -C "$repo" rev-parse -q --verify "$3^{commit}" >/dev/null || fail "$2 has no commit at $3"
  git -C "$repo" archive --format=tar.gz --prefix="$1-$3/" -o "$tarball.part" "$3"
  mv "$tarball.part" "$tarball"
}

url_source() {
  local file=$out/$1
  if [ ! -f "$file" ]; then
    curl -fsSL -C - -o "$file.part" "$2" </dev/null
    matches "$file.part" "$3" || { rm -f "$file.part"; fail "$1 does not match sha256 $3"; }
    mv "$file.part" "$file"
  fi
  matches "$file" "$3" || fail "$1 does not match sha256 $3"
}

tag_is() {
  [ "$(git ls-remote "$1" "refs/tags/$2" | cut -f1)" = "$3" ] || fail "$1 tag $2 is not $3"
}

bun_commit=744846f844374847c902b5e7fd59b4342a51ef99
tag_is https://github.com/oven-sh/bun.git bun-v1.4.2 "$bun_commit"
tag_is https://github.com/google/brotli.git v1.1.0 ed738e842d2fbdf2d6459e39267a633c4a9b2f5d

while read -r name repository commit <&3; do
  git_source "$name" "$repository" "$commit"
done 3<<'GIT'
bun https://github.com/oven-sh/bun.git 744846f844374847c902b5e7fd59b4342a51ef99
WebKit https://github.com/oven-sh/WebKit.git 2e2aa2290fac856d6f451ceacb58f7f5b44dd057
tinycc https://github.com/oven-sh/tinycc.git 05f0fafaa3be31e31d7b4b5c17dc60f62c991171
boringssl https://github.com/oven-sh/boringssl.git 41bf9b59c2ebf277a7aa427e1ecad5cc80dd4d4f
brotli https://github.com/google/brotli.git ed738e842d2fbdf2d6459e39267a633c4a9b2f5d
cares https://github.com/c-ares/c-ares.git c7a3138dcfe3bb0eaaf10c0c24c36dc66dc790ab
hdrhistogram https://github.com/HdrHistogram/HdrHistogram_c.git be60a9987ee48d0abf0d7b6a175bad8d6c1585d1
highway https://github.com/google/highway.git 2607d3b5b0113992fe84d3848859eae13b3b52c1
libarchive https://github.com/libarchive/libarchive.git ded82291ab41d5e355831b96b0e1ff49e24d8939
libdeflate https://github.com/ebiggers/libdeflate.git c8c56a20f8f621e6a966b716b31f1dedab6a41e3
libjpeg-turbo https://github.com/libjpeg-turbo/libjpeg-turbo.git e352b02f794f701407b39af08576035ba3360d60
libspng https://github.com/randy408/libspng.git fb768002d4288590083a476af628e51c3f1d47cd
libwebp https://github.com/webmproject/libwebp.git b7e29b9d75bd31422b00c2a446d49d7af06c328d
lolhtml https://github.com/oven-sh/lol-html.git 725ce499aa9b71e38b7a2d0a9fbb6d7294a4079e
lshpack https://github.com/litespeedtech/ls-hpack.git 8905c024b6d052f083a3d11d0a169b3c2735c8a1
lsqpack https://github.com/litespeedtech/ls-qpack.git 1e9c5b8e59f8161c54f168a570c8bfdc59ded0c3
lsquic https://github.com/litespeedtech/lsquic.git 3181911301b1aa4f54c1ed690901abc674ee08fb
mimalloc https://github.com/oven-sh/mimalloc.git 6a64e1ba7f5b2130d4efccb67ec87fd0003f0f6a
picohttpparser https://github.com/h2o/picohttpparser.git 066d2b1e9ab820703db0837a7255d92d30f0c9f5
rust-argon2 https://github.com/sru-systems/rust-argon2.git ed81866f163f0c7026aa6fd8388adf37242eb32a
zlib https://github.com/zlib-ng/zlib-ng.git 12731092979c6d07f42da27da673a9f6c7b13586
zstd https://github.com/facebook/zstd.git f8745da6ff1ad1e7bab384bd1f9d742439278e99
GIT

while read -r file url sum <&3; do
  url_source "$file" "$url" "$sum"
done 3<<'ARCHIVES'
icu4c-78.3-sources.tgz https://github.com/unicode-org/icu/releases/download/release-78.3/icu4c-78.3-sources.tgz 3a2e7a47604ba702f345878308e6fefeca612ee895cf4a5f222e7955fabfe0c0
node-v26.3.0-headers.tar.gz https://nodejs.org/dist/v26.3.0/node-v26.3.0-headers.tar.gz fca113c5d5add8bfb1aa31129a24acb8d49aa69ab3c22a2cc569aec88960526d
domain-browser-4.23.0.tgz https://registry.npmjs.org/domain-browser/-/domain-browser-4.23.0.tgz 7120ea4ac2e85039a17cb45f5987ee5b6741efc59853644de9c729a6138e0cf0
gcc-13.1.0.tar.xz https://ftp.gnu.org/gnu/gcc/gcc-13.1.0/gcc-13.1.0.tar.xz 61d684f0aa5e76ac6585ad8898a2427aade8979ed5e7f85492286c4dfc13ee86
gcc-13_13.1.0-8ubuntu1~20.04.2.debian.tar.xz https://launchpad.net/~ubuntu-toolchain-r/+archive/ubuntu/test/+sourcefiles/gcc-13/13.1.0-8ubuntu1~20.04.2/gcc-13_13.1.0-8ubuntu1~20.04.2.debian.tar.xz d165b3587300b0ff1d70ec325f5d5fa5f5e25d470c0926e723556183dd9317a9
glibc_2.31.orig.tar.xz https://launchpad.net/ubuntu/+archive/primary/+sourcefiles/glibc/2.31-0ubuntu9.18/glibc_2.31.orig.tar.xz 2b22c7b04a36747d6c74796a73193a6f8856bfd1efc551b5db96baefa053fe5e
glibc_2.31-0ubuntu9.18.debian.tar.xz https://launchpad.net/ubuntu/+archive/primary/+sourcefiles/glibc/2.31-0ubuntu9.18/glibc_2.31-0ubuntu9.18.debian.tar.xz 958d60a6e4f212f6438862b2ac2a4c45eca75891b5dc1894f62053cc775d2ea3
ARCHIVES

crates=$(git -C "$out/.git-cache/bun" show "$bun_commit:Cargo.lock" | awk '
  { gsub(/"/, "") }
  /^\[\[package\]\]$/ { name = ""; version = ""; registry = 0 }
  /^name = / { name = $3 }
  /^version = / { version = $3 }
  /^source = / {
    if ($3 != "registry+https://github.com/rust-lang/crates.io-index") { print "FAILED: unsupported Cargo.lock source " $3 > "/dev/stderr"; exit 1 }
    registry = 1
  }
  /^checksum = / && registry { print name, version, $3 }
')

while read -r name version sum <&3; do
  grep -qxF "$name $version $sum" <<<"$crates" || fail "$name $version $sum is not in Bun's Cargo.lock"
done 3<<'MPL'
cssparser 0.36.0 dae61cf9c0abb83bd659dab65b7e4e38d8236824c85f0f804f173567bda257d2
cssparser-macros 0.6.1 13b588ba4ac1a99f7f2964d24b3d896ddc6bf847ee3855dbd4366f058cfcd331
selectors 0.33.0 feef350c36147532e1b79ea5c1f3791373e61cbd9a6a2615413b3807bb164fb7
dtoa-short 0.3.5 cd1511a7b6a56299bd043a9c167a6d2bfb37bf84a6dfceaba651168adfb43c87
MPL

while read -r name version sum <&3; do
  url_source "crates/$name-$version.crate" "https://static.crates.io/crates/$name/$name-$version.crate" "$sum"
done 3<<<"$crates"

cd "$out"
sha256 -- *.tar.gz *.tar.xz *.tgz crates/*.crate >SHA256SUMS
echo "$(wc -l <SHA256SUMS | tr -d ' ') files verified; checksums in $out/SHA256SUMS"
