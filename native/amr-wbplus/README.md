# AMR-WB+ development

## Rust implementation

The [Rust crate](rust/) implements raw AMR-WB+ framing, ACELP and TCX core
parameter parsing, ACELP innovation decoding for the five lowest core rates,
TCX spectrum transforms and RE8 lattice rounding, and low-band linear
prediction from supplied spectral pairs. It also reconstructs the weighted TCX
target from a de-shaped spectrum using the decoded gain and windowed overlap.
It follows
[TS 26.290](https://www.etsi.org/deliver/etsi_ts/126200_126299/126290/18.00.00_60/ts_126290v180000p.pdf)
and [TS 26.190](https://www.etsi.org/deliver/etsi_ts/126100_126199/126190/18.00.00_60/ts_126190v180000p.pdf).
The crate is AGPL-3.0-only and builds offline with Rust 1.85 or newer.

`transport` is the framing used by the local reference tools' `-ff raw`
option. `storage` is the raw storage framing in TS 26.290 §8.3. Repacking
preserves the payload of each packet and expects complete, ordered extension
superframes. `inspect` reports stream duration and the parsed core block types.

```sh
npm run amr-wbplus:rust -- inspect transport stereo.wb+
npm run amr-wbplus:rust -- repack transport storage stereo.wb+ stereo-storage.wb+
npm run test:amr-wbplus:rust
```

PCM decoding and encoding are incomplete. They still need the codec's numeric
codebooks, the remaining ACELP and TCX excitation processing, bandwidth
extension, stereo synthesis, and conformance testing. The Rust executable is
a local development tool outside the desktop codec registry and release build.

## Local reference encoder and decoder

The build uses the 3GPP TS 26.304 floating-point reference codec to produce
standalone command-line tools for raw AMR-WB+ files. It uses the official
ETSI V18.0.0 source archive, which carries the v6.6.0 C implementation.
The archive is supplied by the caller. The source and built programs are
outside Soundscaper’s distribution and desktop import/export paths.

The archive carries no explicit redistribution license for the
[June 2006 v6.6.0 implementation](https://www.etsi.org/deliver/etsi_ts/126300_126399/126304/06.06.00_60/ts_126304v060600p.pdf#page=2).
The [ETSI software copyright clause adopted in 2011](https://portal.etsi.org/directives/29_directives_jan_2012.pdf#page=37)
postdates the original contribution. Redistribution requires a verified grant
covering that code.
An independent implementation also needs the normative numeric data. For
example, [TS 26.290 §6.2](https://www.etsi.org/deliver/etsi_ts/126200_126299/126290/18.00.00_60/ts_126290v180000p.pdf#page=62)
defines how to use the high-band gain codebook and the reference package
supplies its entries.

On little-endian Linux, [obtain the ETSI source archive](https://www.etsi.org/deliver/etsi_ts/126300_126399/126304/18.00.00_60/ts_126304v180000p0.zip)
under the terms applicable to your use. Install a C compiler, `unzip` and
the usual GNU core utilities. Run the build from the repository root with a
fresh output directory.

```sh
mkdir -p private
npm run build:amr-wbplus -- /path/to/ts_126304v180000p0.zip private/amr-wbplus
```

The build pins the archive’s SHA-256, normalizes Windows include separators
in a scratch copy, and links the reference codec with local stubs that reject
the 3GP container interfaces. No precompiled code from the archive is loaded.
Mode 23 selects mono AMR-WB+ and mode 47 selects stereo AMR-WB+. The example
uses a 48 kHz, stereo PCM16 WAV. Encode and decode with `-ff raw`.

```sh
private/amr-wbplus/amr-wbplus-encode -mi 47 -ff raw -if stereo.wav -of stereo.wb+
private/amr-wbplus/amr-wbplus-decode -ff raw -fs 48000 -if stereo.wb+ -of decoded.wav
```

Use `-mi 23` on encode and `-mono` on decode for mono PCM. The reference
programs operate in codec frames and may shorten the end of a partial
superframe. Use the raw format and options described in
[TS 26.304 Annex A](https://www.etsi.org/deliver/etsi_ts/126300_126399/126304/18.00.00_60/ts_126304v180000p.pdf)
for mode and input/output details.

Run the local mono and stereo smoke test with the same archive.

```sh
SCAPE_AMR_WBPLUS_REFERENCE_ARCHIVE=/path/to/ts_126304v180000p0.zip node --import tsx --test tests/amr-wbplus-local-build.test.ts
```
