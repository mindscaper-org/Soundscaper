#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
set -eu
version=$1
emcmake cmake -S "/build/libsndfile-$version" -B /build/compile \
    -DCMAKE_BUILD_TYPE=Release -DCMAKE_C_FLAGS_RELEASE='-O3 -flto -msimd128 -DNDEBUG' \
    -DBUILD_SHARED_LIBS=OFF -DBUILD_TESTING=OFF -DBUILD_PROGRAMS=OFF -DBUILD_EXAMPLES=OFF \
    -DENABLE_EXTERNAL_LIBS=OFF -DENABLE_MPEG=OFF -DENABLE_CPACK=OFF
cmake --build /build/compile --parallel 2 --target sndfile
emcc /work/native/sndfile-tool/wasm.c /work/native/sndfile-tool/codec.c /build/compile/libsndfile.a \
    -I/build/compile/include "-I/build/libsndfile-$version/include" \
    -O3 -flto -msimd128 --no-entry -fno-fast-math -sFILESYSTEM=1 \
    -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=worker \
    -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=16777216 -sMAXIMUM_MEMORY=67108864 \
    -sSTACK_SIZE=524288 -Wl,--strip-all -o /build/sndfile-codec.mjs
