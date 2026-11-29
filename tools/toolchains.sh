#!/bin/sh
# The pinned toolchain, as tools/toolchains.txt pins it: wasi-sdk, which builds helper/echo.c.
#
#   tools/toolchains.sh fetch [name...]    downloads each archive and checks its sha256; the one step that needs network
#   tools/toolchains.sh unpack [name...]   unpacks the archives
#   tools/toolchains.sh env                prints the setting that tools/echo.sh gives the build
#
# A name is a first word of tools/toolchains.txt; with none, every toolchain. They go in $TOOLCHAINS, default
# tmp/toolchains. An author with their own wasi-sdk skips this script and sets WASI_SDK.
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
    ;;
  *) sed -n '2,8p' "$0" >&2; exit 2 ;;
esac
