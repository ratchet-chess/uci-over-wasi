#!/bin/sh
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 the uci-over-wasi contributors. The license's text is in LICENSE.
# cargo's RUSTC_WRAPPER for tools/adapted.sh: runs rustc with the checkout's path mapped to a fixed one, so a module
# is the same file whatever folder it is built in. UOW_ROOT is the checkout.
exec "$@" --remap-path-prefix="$UOW_ROOT=/uci-over-wasi"
