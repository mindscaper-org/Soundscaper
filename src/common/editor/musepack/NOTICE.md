# Musepack WebAssembly

Soundscaper and Framescaper ship a restricted build of the
[Musepack r475 libraries and tools](https://www.musepack.net/index.php?pg=src).
The Musepack Development Team and the individual upstream authors retain their
copyright. The decoder uses libmpcdec under BSD-3-Clause. The encoder uses the
upstream mpcenc frame pipeline, libmpcenc and libmpcpsy under LGPL-2.1-or-later.
The Soundscaper encoder adapter also uses LGPL-2.1-or-later. See the upstream
archive, the license texts in this directory and the Emscripten runtime notices.

The source manifest pins the upstream archive, Emscripten build image, local
adapter and patch, and shipped WebAssembly. Both distributions stage the source
archive at `source/musepack/<WASM SHA-256>.zip`. It includes the source,
licenses, and instructions to rebuild and replace the codec. The sequential
WASM adapter accepts bounded byte ranges for SV7 and SV8 and exports SV8 at
quality 5 using bounded PCM and output packets.
