# Monkey’s Audio encoder WebAssembly

Soundscaper and Framescaper ship a standalone encoding module built from
Monkey’s Audio SDK 13.51, copyright Matthew T. Ashland, under the 3-Clause BSD
license. MACLib includes code derived from the RSA Data Security, Inc. MD5
Message-Digest Algorithm for the APE file checksum. The component license
notices accompany the encoder on web and desktop.

The Soundscaper wrapper and build recipe are AGPL-3.0-only. The SDK patch runs
the compression core synchronously inside the application’s export worker
and omits the Linux CPU-feature header on WebAssembly. The build links only
the encoding sources. The wrapper accepts mono or stereo and produces
signed 24-bit PCM at Monkey’s Audio Normal compression.

The source manifest pins the upstream archive, wrapper, patch, toolchain and
module. Install Node.js 26.5.0, Docker and unzip, then run
`npm run build:ape` from the application source checkout. `npm run audit:ape`
checks the local source and module identity, plus its WebAssembly interface.
