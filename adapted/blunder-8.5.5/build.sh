#!/bin/sh
# Builds Blunder 8.5.5: build.sh native|module <tree> <out>
set -eu
kind=$1 tree=$2 out=$3
# Offline, from the module cache that fetch.sh filled; the caches go in the folder it is run in. GOFLAGS keeps the
# -trimpath that tools/adapted.sh sets. The native build is amd64 at GOAMD64=v1, a fixed architecture.
export GOPROXY=off GOTOOLCHAIN=local GOENV=off GOMODCACHE="$PWD/gomod" GOPATH="$PWD/gopath" GOCACHE="$PWD/gocache"
export GOFLAGS="${GOFLAGS:+$GOFLAGS }-mod=readonly"
cd "$tree"
if [ "$kind" = module ]; then
  export GOOS=wasip1 GOARCH=wasm
  mkdir -p internal/uciwasi
  cp "$HELPER/uci_wasi.go" internal/uciwasi/uci_wasi.go
else
  export GOOS=linux GOARCH=amd64 GOAMD64=v1
fi
go build -p "$JOBS" -o "$out" ./blunder
