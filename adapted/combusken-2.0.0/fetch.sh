#!/bin/sh
# Gets Combusken's one dependency, golang.org/x/sys at the version go.mod names, into the module cache the build
# reads, and writes the go.sum the tree lacks: fetch.sh <tree>. go mod download checks the module against the Go
# checksum database and runs none of its code; go.sum takes the two hashes it checked. -modcacherw keeps the cache
# writable, so a later fetch can remove it.
set -eu
state=$PWD
export GOTOOLCHAIN=local GOENV=off GOFLAGS="-mod=mod -modcacherw" GOMODCACHE="$PWD/gomod" GOPATH="$PWD/gopath" GOCACHE="$PWD/gocache"
cd "$1"
version=$(sed -n 's|^require golang.org/x/sys \(.*\)$|\1|p' go.mod)
go mod download -json "golang.org/x/sys@$version" > "$state/sys.json"
sum=$(sed -n 's/^\t"Sum": "\(.*\)",\{0,1\}$/\1/p' "$state/sys.json")
modsum=$(sed -n 's/^\t"GoModSum": "\(.*\)",\{0,1\}$/\1/p' "$state/sys.json")
[ -n "$sum" ] && [ -n "$modsum" ] || { cat "$state/sys.json" >&2; exit 1; }
printf 'golang.org/x/sys %s %s\ngolang.org/x/sys %s/go.mod %s\n' "$version" "$sum" "$version" "$modsum" > go.sum
