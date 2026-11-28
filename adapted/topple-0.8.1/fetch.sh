#!/bin/sh
# Gets Fathom at the commit that Topple's CMakeLists.txt fetches, into the tree where CMake's FetchContent puts
# it, so that the edits patch it with the engine: fetch.sh <tree>. Runs none of its code.
set -eu
fathom=85b69687088a8baf33f911cf0ce31611906fdd12
dest=$1/_deps/fathom-src
mkdir -p "$dest"
git -C "$dest" init -q
git -C "$dest" fetch -q --depth 1 https://github.com/jdart1/Fathom "$fathom"
git -C "$dest" -c advice.detachedHead=false checkout -q FETCH_HEAD
[ "$(git -C "$dest" rev-parse HEAD)" = "$fathom" ] || { echo "Fathom is not at $fathom" >&2; exit 1; }
rm -rf "$dest/.git"
