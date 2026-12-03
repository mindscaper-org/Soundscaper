#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
output=${1:-"$root/src/common/editor/ac3/ac3.wasm"}
archive=${SCAPE_AC3_SOURCE_ARCHIVE:-}
build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT
export LC_ALL=C TZ=UTC SOURCE_DATE_EPOCH=1795847760
if [[ -z "$archive" ]]; then
	archive="$build/ffmpeg-9.0.3.tar.xz"
	curl --fail --silent --show-error --location https://ffmpeg.org/releases/ffmpeg-9.0.3.tar.xz --output "$archive"
fi
[[ $(wc -c < "$archive") -eq 12088292 ]]
printf '%s  %s\n' ca9648b3add91f598ae8fecdddc18d8e58adc210efff22fd14a3ed39664aa7da "$archive" | sha256sum --check
emcc --version | head -n 1 | awk '$0 !~ /3\.1\.64( |$)/ { exit 1 }'
tar -xJf "$archive" -C "$build"
cd "$build/ffmpeg-9.0.3"
./configure --arch=wasm32 --target-os=none --enable-cross-compile \
	--cc=emcc --cxx=em++ --ar=emar --nm=emnm --ranlib=emranlib \
	--disable-everything --disable-autodetect --disable-network --disable-programs \
	--disable-doc --disable-debug --disable-asm --disable-pthreads --disable-avdevice \
	--disable-avformat --disable-avfilter --disable-swresample --disable-swscale \
	--enable-encoder=ac3 --enable-decoder=ac3
for component in ENCODER DECODER PARSER; do
	[[ $(grep -c "^#define CONFIG_.*_${component} 1$" config_components.h) -eq 1 ]]
	grep -qx "#define CONFIG_AC3_${component} 1" config_components.h
done
make -j "${SCAPE_AC3_BUILD_JOBS:-4}" libavcodec/libavcodec.a libavutil/libavutil.a
emcc -O3 -I. "$root/src/common/editor/ac3/ac3-wasm.c" libavcodec/libavcodec.a libavutil/libavutil.a \
	-Wl,--wrap=localtime_r -Wl,--wrap=mktime --no-entry -s STANDALONE_WASM -s INITIAL_MEMORY=8388608 -s STACK_SIZE=262144 \
	-s FILESYSTEM=0 -s MALLOC=emmalloc \
	-s EXPORTED_FUNCTIONS=_scac_version,_scac_open,_scac_close,_scac_pcm,_scac_packet,_scac_encode,_scac_decode \
	-o "$output"
