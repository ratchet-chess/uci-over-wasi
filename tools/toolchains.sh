#!/bin/sh
# The toolchains that build an adapted engine, as tools/toolchains.txt pins them.
#
#   tools/toolchains.sh fetch [name...]    downloads each archive and checks its sha256; the one step that needs network
#   tools/toolchains.sh unpack [name...]   unpacks the archives: wasi-sdk/, rust/, rust-nightly/, go/, zig/ and zig-0.17/
#   tools/toolchains.sh env                prints the settings that tools/adapted.sh gives a build
#
# A name is wasi-sdk, rust, rust-nightly, go, zig or zig-0.17; with none, every toolchain. They go in $TOOLCHAINS,
# default tmp/toolchains. rust-nightly is a dated nightly, for an engine that needs unstable features; a build puts it
# on PATH from RUST_NIGHTLY. zig-0.17 is a second Zig, for an engine that the first one cannot build; a build puts it
# on PATH from ZIG_0_17. An author with their own toolchains skips this script and sets WASI_SDK, and puts cargo, go or
# zig on PATH.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
T=${TOOLCHAINS:-$here/tmp/toolchains}
pins=$here/tools/toolchains.txt
cmd=${1:-}
[ $# -gt 0 ] && shift
wanted() { [ -z "$names" ] || case " $names " in *" $1 "*) true ;; *) false ;; esac; }
names=$*

case "$cmd" in
  fetch)
    mkdir -p "$T/archives"
    grep -v '^#' "$pins" | while read -r name sha url; do
      wanted "$name" || continue
      file=$T/archives/${url##*/}
      if [ ! -f "$file" ]; then
        curl -sSLf -o "$file.part" "$url"
        echo "$sha  $file.part" | sha256sum -c --quiet -
        mv "$file.part" "$file"
      fi
      echo "$sha  $file" | sha256sum -c --quiet -
    done
    ;;
  unpack)
    grep -v '^#' "$pins" | while read -r name sha url; do
      wanted "$name" || continue
      file=$T/archives/${url##*/}
      echo "$sha  $file" | sha256sum -c --quiet -
      # --no-same-owner: as root in a container, tar would give each file the archive's owner, whom the host's user
      # cannot delete
      case "$name" in
        rust|rust-nightly)
          # a Rust archive holds components, each a tree to put over the others; its installer is not run
          rm -rf "$T/unpack" && mkdir -p "$T/unpack" "$T/$name"
          tar -xzf "$file" -C "$T/unpack" --strip-components=1 --no-same-owner
          while read -r part; do
            (cd "$T/unpack/$part" && tar -cf - --exclude=./manifest.in .) | tar -xf - -C "$T/$name" --no-same-owner
          done < "$T/unpack/components"
          rm -rf "$T/unpack"
          ;;
        *)
          rm -rf "$T/$name" && mkdir -p "$T/$name"
          tar -xf "$file" -C "$T/$name" --strip-components=1 --no-same-owner
          ;;
      esac
    done
    ;;
  env)
    echo "export WASI_SDK=$T/wasi-sdk"
    echo "export PATH=$T/rust/bin:$T/go/bin:$T/zig:\$PATH"
    echo "export RUST_NIGHTLY=$T/rust-nightly"
    echo "export ZIG_0_17=$T/zig-0.17"
    ;;
  *) sed -n '2,8p' "$0" >&2; exit 2 ;;
esac
