#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
set -eu

for input in APECompressCore.h APECompressCore.cpp APECompressCreate.cpp; do
    sed -i 's/\r$//' "Source/MACLib/$input"
done
sed -i 's/\r$//' Source/Shared/CPUFeatures.cpp
patch -p1 --input=scape/synchronous-encoder.patch

em++ -std=c++17 -O2 -flto -fwrapv -DPLATFORM_LINUX -ISource/MACLib -ISource/Shared \
    scape/ape-encoder.cpp \
    Source/MACLib/APECompressCore.cpp Source/MACLib/APECompressCreate.cpp \
    Source/MACLib/BitArray.cpp Source/MACLib/MD5.cpp Source/MACLib/NewPredictor.cpp \
    Source/MACLib/NNFilter.cpp Source/MACLib/NNFilterGeneric.cpp Source/MACLib/Prepare.cpp \
    Source/Shared/CPUFeatures.cpp Source/Shared/CRC.cpp Source/Shared/GlobalFunctions.cpp \
    --no-entry -sSTANDALONE_WASM=1 -sFILESYSTEM=0 -sALLOW_MEMORY_GROWTH=1 \
    -sINITIAL_MEMORY=8388608 -sMAXIMUM_MEMORY=16777216 -sSTACK_SIZE=524288 \
    -sMALLOC=emmalloc -sASSERTIONS=0 -sERROR_ON_UNDEFINED_SYMBOLS=1 \
    -sEXPORTED_FUNCTIONS=_scape_ape_open,_scape_ape_input,_scape_ape_write,_scape_ape_output,_scape_ape_take,_scape_ape_finish,_scape_ape_prefix,_scape_ape_close \
    -Wl,--strip-all -o ape-encoder.wasm
