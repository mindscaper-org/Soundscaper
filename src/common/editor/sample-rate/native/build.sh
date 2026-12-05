#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
set -eu

tar -xzf libsamplerate-0.2.2.tar.gz
src=/build/libsamplerate-0.2.2
emcc /work/src/common/editor/sample-rate/native/resample.c \
    "$src/src/samplerate.c" "$src/src/src_sinc.c" "$src/src/src_linear.c" "$src/src/src_zoh.c" \
    -I"$src/include" -std=gnu11 -DHAVE_STDBOOL_H=1 -DHAVE_VISIBILITY=1 \
    -DENABLE_SINC_FAST_CONVERTER=1 '-DPACKAGE="libsamplerate"' '-DVERSION="0.2.2"' \
    -O3 -flto --no-entry -Wl,--strip-all \
    -sSTANDALONE_WASM=1 -sFILESYSTEM=0 -sMALLOC=emmalloc -sALLOW_MEMORY_GROWTH=1 \
    -sINITIAL_MEMORY=262144 -sMAXIMUM_MEMORY=134217728 \
    '-sEXPORTED_FUNCTIONS=["_malloc","_free","_scsrc_open","_scsrc_process","_src_delete"]' \
    -o /build/samplerate.wasm
