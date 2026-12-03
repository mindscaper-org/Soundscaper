# Framescaper bundled legacy video codecs

Framescaper links a restricted subset of FFmpeg 9.0.3 into `wmv.wasm`.
FFmpeg contributors hold copyright to their respective files. The signed
upstream release and its source files carry the individual notices. FFmpeg is
distributed here under LGPL-2.1-or-later. See [the license](licenses/FFMPEG-LGPL-2.1.txt)
and [FFmpeg's license page](https://ffmpeg.org/legal.html).

The [source manifest](source-manifest.json) lists the exact FFmpeg codec,
demuxer, muxer and filter configuration. The module imports supported legacy
picture as a VP9/Opus WebM editing file and processes only the byte buffers
supplied by the worker. Framescaper's AGPL-3.0-only wrapper also encodes
WMV 7 and 8 with optional WMA Standard v2 audio. The module contains no
FFmpeg executable, filesystem access or network protocol.

The VP9 encoder uses libvpx 1.16.0. Copyright (c) 2010 The WebM Project authors.
See the [BSD-3-Clause license](licenses/LIBVPX.txt) and the
[additional patent grant](licenses/LIBVPX-PATENTS.txt).

The corresponding-source archive contains both upstream tarballs, the FFmpeg
signature and key, wrapper code, build recipe, and licenses. Browser and desktop renderer
builds stage it at `source/wmv/<WASM SHA-256>.zip`. See the archive README for
rebuilding and replacing the module. The source manifest records the exact
inputs, enabled components, toolchain and payload identity. The archive also
contains the Emscripten, compiler-rt, musl, libc++ and libc++abi notices.
