# libsndfile WebAssembly codec

Soundscaper and Framescaper use libsndfile 1.2.2 under LGPL-2.1-or-later for
audio import and export in dedicated renderer workers. See `COPYING` for the
license text.
The build uses the pinned upstream source, the WAV cue-label backport in
`native/sndfile-tool/wavlike-cue-label.patch`, and the frontend sources in that
same directory. The emitted loader and WebAssembly module in `native/` are pinned in
`source-manifest.json`. External codec libraries and MPEG support are disabled.
The browser source archive includes the upstream archive and the recipe for
rebuilding the WebAssembly module and its loader.
