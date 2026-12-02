# Framescaper bundled WMV encoder

Framescaper links a restricted subset of FFmpeg 9.0.3 into `wmv.wasm`.
FFmpeg contributors hold copyright to their respective files. The signed
upstream release and its source files carry the individual notices. FFmpeg is
distributed here under LGPL-2.1-or-later. See [the license](licenses/FFMPEG-LGPL-2.1.txt)
and [FFmpeg's license page](https://ffmpeg.org/legal.html).

The enabled FFmpeg components are the WMV 7, WMV 8, and WMA v2 encoders and the
ASF muxer, with their library dependencies. The module has no FFmpeg executable,
media input parser, network protocol or filesystem. Framescaper's AGPL-3.0-only
wrapper converts RGBA to BT.601 YUV420 and muxes the picture with optional PCM
encoded as WMA Standard v2. The UTC shim supplies deterministic metadata time.

The corresponding-source archive contains the signed upstream tarball, signature
and key, wrapper code, build recipe, and license. Browser and desktop renderer
builds stage it at `source/wmv/<WASM SHA-256>.zip`. See the archive README for
rebuilding and replacing the module. The source manifest records the exact
inputs, enabled components, toolchain and payload identity. The archive also
contains the Emscripten, compiler-rt, musl, libc++ and libc++abi notices.
