# Built-in legacy audio codec WebAssembly

Soundscaper and Framescaper distribute this restricted FFmpeg 9.0.3 module
under LGPL-2.1-or-later. The Soundscaper adapter and build recipe are
AGPL-3.0-only. See the included FFmpeg license and the Emscripten runtime notices.

The build enables the audio codecs and demuxers in the source manifest. The
adapter exposes only the input and output profiles in
`legacy-audio-profile.ts`. Input is supplied through an application-owned media
reader. The module has no command-line interface, network protocols, or host
filesystem access. The AAC decoder patch accepts AAC-LC and rejects SBR and
parametric stereo. The MPEG audio demuxer patch retains Layer I/II packets
when the stereo coding mode changes at a frame boundary and admits a single
complete Layer I/II frame. DTS decoding uses the core only.
Monkey’s Audio uses FFmpeg’s APE demuxer and decoder for 8-, 16-, and 24-bit
mono or stereo input.

Browser releases and desktop renderers stage the corresponding-source archive
at `source/legacy-audio/<WASM SHA-256>.zip`. It includes the signed upstream
release, build configuration, local adapter and patch, licenses, and instructions
for rebuilding and replacing the module.
