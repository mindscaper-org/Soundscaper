#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
build=$1
output=$2
export LC_ALL=C TZ=UTC SOURCE_DATE_EPOCH=1796227200 CFLAGS="-O3 -fwrapv" CXXFLAGS="-O3 -fwrapv"
emcc --version | sed -n '1p' | awk '$0 !~ /3\.1\.64( |$)/ { exit 1 }'

tar -xzf "$build/opencore-amr_0.1.6.orig.tar.gz" -C "$build"
tar -xzf "$build/vo-amrwbenc_0.1.3.orig.tar.gz" -C "$build"
opencore="$build/opencore-amr-0.1.6"
visualon="$build/vo-amrwbenc-0.1.3"
for source in "$opencore" "$visualon"; do
	(
		cd "$source"
		emconfigure ./configure --host=wasm32-unknown-none --disable-shared --enable-static
		emmake make -j "${SCAPE_AMR_BUILD_JOBS:-4}"
	)
done

emcc -O3 -fwrapv -I"$opencore/amrnb" -I"$opencore/amrwb" -I"$visualon" \
	"$root/src/common/editor/amr/amr-wasm.c" "$opencore/amrnb/.libs/libopencore-amrnb.a" \
	"$opencore/amrwb/.libs/libopencore-amrwb.a" "$visualon/.libs/libvo-amrwbenc.a" \
	--no-entry -s STANDALONE_WASM -s INITIAL_MEMORY=1048576 -s STACK_SIZE=131072 \
	-s FILESYSTEM=0 -s MALLOC=emmalloc \
	-s EXPORTED_FUNCTIONS=_scamr_open,_scamr_close,_scamr_pcm,_scamr_packet,_scamr_encode,_scamr_decode \
	-o "$output"
