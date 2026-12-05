#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
set -eu

tar -xJf libogg-1.3.6.tar.xz
src=/build/libogg-1.3.6
mkdir ogg-build
cd ogg-build
emconfigure "$src/configure" --disable-shared --enable-static --disable-dependency-tracking
emcc /work/src/common/editor/ogg/native/metadata.c "$src/src/framing.c" \
    -I"$src/include" -Iinclude -O3 -flto --no-entry -Wl,--strip-all \
    -sSTANDALONE_WASM=1 -sFILESYSTEM=0 -sMALLOC=emmalloc -sALLOW_MEMORY_GROWTH=1 \
    -sINITIAL_MEMORY=262144 -sMAXIMUM_MEMORY=67108864 \
    '-sEXPORTED_FUNCTIONS=["_malloc","_free","_scogg_verify_page","_scogg_checksum","_scogg_begin_comments","_scogg_flush_comments","_scogg_end_comments"]' \
    -o /build/ogg.wasm
