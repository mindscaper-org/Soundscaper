#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
set -euo pipefail

if [[ $# -ne 2 ]]; then
	echo "Usage: bash scripts/build-amr-wbplus.sh <ts_126304v180000p0.zip> <new-output-directory>" >&2
	exit 2
fi
root=$(cd "$(dirname "$0")/.." && pwd)
archive=$1
output=$2
build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT
export LC_ALL=C

cp "$archive" "$build/reference.zip"
printf '%s  %s\n' 651b651a183b3f718deb8eeec1487acb316af2e0145375d071ece153822572b2 \
	"$build/reference.zip" | sha256sum --check
unzip -p "$build/reference.zip" 26304-i00_ANSI-C_source_code.zip > "$build/source.zip"
unzip -q "$build/source.zip" '*/c-code/common/*.c' '*/c-code/encoder/*.c' '*/c-code/decoder/*.c' \
	'*/c-code/include/*.h' '*/c-code/lib_amr/*.c' '*/c-code/lib_amr/*.h' -d "$build"
source="$build/26304_ANSI-C_source_code_v6_6_0/c-code"
find "$source" -name '*.c' -exec sed -i '/^#include /s@\\@/@g' {} +
common=("$source"/lib_amr/*.c "$root/native/amr-wbplus/raw-only-container.c")
for file in "$source"/common/*.c; do
	[[ ${file##*/} == 3gpp_mod.c ]] || common+=("$file")
done
encoder=()
decoder=()
for file in "$source"/encoder/*.c; do
	[[ ${file##*/} == enc_wbplus.c ]] || encoder+=("$file")
done
for file in "$source"/decoder/*.c; do
	[[ ${file##*/} == dec_wbplus.c ]] || decoder+=("$file")
done
for direction in encode decode; do
	main="$source/encoder/enc_wbplus.c"
	[[ $direction == encode ]] || main="$source/decoder/dec_wbplus.c"
	"${CC:-cc}" -std=gnu11 -O2 -fcommon -fwrapv -I"$source/include" \
		"${common[@]}" "${encoder[@]}" "${decoder[@]}" "$main" -lm -o "$build/amr-wbplus-$direction"
done
mkdir "$output"
install -m 755 "$build/amr-wbplus-encode" "$build/amr-wbplus-decode" "$output"
