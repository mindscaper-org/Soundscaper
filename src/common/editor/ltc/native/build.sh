#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
set -eu

tar -xzf libltc-1.3.2.tar.gz
src=/build/libltc-1.3.2/src
emcc /work/src/common/editor/ltc/native/ltc-adapter.c \
    "$src/ltc.c" "$src/decoder.c" "$src/encoder.c" "$src/timecode.c" \
    -I"$src" -std=gnu11 -O3 -flto --no-entry -Wl,--strip-all \
    -sSTANDALONE_WASM=1 -sFILESYSTEM=0 -sMALLOC=emmalloc -sALLOW_MEMORY_GROWTH=1 \
    -sINITIAL_MEMORY=262144 -sMAXIMUM_MEMORY=1048576 \
    '-sEXPORTED_FUNCTIONS=["_malloc","_free","_scltc_pack","_scltc_read","_ltc_decoder_create","_ltc_decoder_free","_ltc_decoder_write_float"]' \
    -o /build/ltc.wasm
