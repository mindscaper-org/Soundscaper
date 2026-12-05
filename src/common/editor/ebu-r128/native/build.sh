#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
set -eu

tar -xzf libebur128-1.2.6.tar.gz
src=/build/libebur128-1.2.6/ebur128
emcc /work/src/common/editor/ebu-r128/native/k-weighting.c \
    -I"$src" -I"$src/queue" -std=gnu11 -O3 -flto --no-entry -Wl,--strip-all \
    -sSTANDALONE_WASM=1 -sFILESYSTEM=0 -sMALLOC=emmalloc -sALLOW_MEMORY_GROWTH=1 \
    -sINITIAL_MEMORY=262144 -sMAXIMUM_MEMORY=33554432 \
    '-sEXPORTED_FUNCTIONS=["_malloc","_free","_scebu_open","_scebu_weight"]' \
    -o /build/ebu-r128.wasm
