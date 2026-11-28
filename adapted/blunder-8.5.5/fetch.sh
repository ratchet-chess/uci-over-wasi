#!/bin/sh
# Gets Blunder's one dependency, golang.org/x/exp at the version go.sum names, into the module cache the build
# reads: fetch.sh <tree>. go mod download checks each module against go.sum and runs none of its code.
set -eu
export GOTOOLCHAIN=local GOENV=off GOFLAGS=-mod=readonly GOMODCACHE="$PWD/gomod" GOPATH="$PWD/gopath" GOCACHE="$PWD/gocache"
cd "$1"
go mod download
