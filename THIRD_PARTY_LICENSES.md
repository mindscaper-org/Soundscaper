# Third-party browser runtime notices

## ReCycle audio import

The shared ReCycle import worker includes a read-only build of VelociLoops
commit `f77609ec70b7bb6db362ba97030bd9703539fa01` under the
[Unlicense](LICENSES/VelociLoops-Unlicense.txt). The [decoder notice](src/common/editor/rex/NOTICE.md)
links the source pins, build recipe, and payload verification.

## Basic Pitch music transcription

Spotify Basic Pitch supplies the optional instrument-agnostic polyphonic
transcription model. Copyright Spotify AB; code and the repository-distributed
checkpoint use Apache-2.0. The complete unmodified upstream
[license](LICENSES/local-models/basic-pitch-LICENSE.txt),
[NOTICE](LICENSES/local-models/basic-pitch-NOTICE.txt), and
[README](LICENSES/local-models/basic-pitch-README.md) are retained at revision
`fa5997af0a8210982619003269994a1be25eddf3`.

The exact `basic_pitch/saved_models/icassp_2022/nmp.onnx` artifact is 230444
bytes, SHA-256 `2c3c1d144bfa61ad236e92e169c13535c880469a12a047d4e73451f2c059a0ec`.
It is an identity mirror, with no modification or conversion. Its graph
signatures are retained in `evidence/basic-pitch-model-inspection.json`.
Source and notice hashes are in `config/basic-pitch-model-source.json`.
Soundscaper's TypeScript note decoder and MIDI publication code are original
AGPL-3.0-only implementation code.

The upstream paper identifies MAESTRO, GuitarSet, MedleyDB-Pitch, iKala and Slakh
as training sources. The model download contains the ONNX checkpoint. Public
readback is recorded in [the Basic Pitch publication receipt](evidence/local-model-publication/basic-pitch.json).
Model Manager downloads the pinned mirror from the product asset server.

## Optional desktop Windows VST3 bridge

Soundscaper Linux x64 desktop packages include yabridge by Robbert van der Helm
and contributors, under GPL-3.0-or-later. The exact source revision and patched
VST3 SDK revision are recorded in `config/yabridge-native-payload.json`.
Yabridge's older VST3 SDK uses its GPL Version 3 alternative; Soundscaper's
separate native host retains its existing SDK license selection.

The desktop runtime directory `runtime/native/yabridge/linux-x64/` contains
the GPL license, `SOURCE.json`, and `corresponding-source.tar.gz`. The source
archive includes the bridge, its pinned Asio, bitsery, function2, ghc_filesystem,
tomlplusplus and VST3 dependencies, their original notices, the SDK compatibility
patch and the Soundscaper Wine process launcher. `scripts/build-yabridge.mjs`
records the build recipe; the staged manifest records each distributed file's
length and SHA-256. Wine and third-party Windows plugin binaries are externally
installed and are not included in Soundscaper packages.

## MIDI synthesis runtimes

`libadlmidi-js` 2.2.0 provides the JavaScript interface to libADLMIDI 1.6.2
(revision `ad001c83551779934bacd642fce801c51a5b7b4c`). The wrapper is LGPL-3.0;
libADLMIDI contains GPL-3.0-or-later core code and LGPL-2.1-or-later Nuked OPL3
code. Authors include Joel Yliluoma, Vitaly Novichkov, Jean Pierre Cimalando,
Nuke.YKT (2013–2020), and Tony Gies (2026 Nuked-OPL3-fast modifications).
Soundscaper selects the Nuked slim build with no embedded game-derived banks.
The distributed FM reference patches are original Soundscaper data.

`js-synthesizer` 1.13.0 is Copyright (C) 2018 jet, under BSD-3-Clause.
Its separately licensed FluidSynth 2.4.6 Emscripten runtime is LGPL-2.1-or-later,
from `jet2jet/fluidsynth-emscripten` revision
`99bf7094cf517095b7a944ccf5f74072436bfa3f` (`v2.4.6-em-2`). The build without
libsndfile is selected. The Vite adapter separates its unchanged embedded WASM
payload and exports the upstream Module; it adds no evaluator or remote loader.
FluidSynth's authors and acknowledgements are retained in the pinned source.
The small harmonic SoundFont reference bank is generated from original
Soundscaper code and contains no third-party samples. It is a reference bank,
not a sampled acoustic General MIDI library.

Complete license texts are in [LICENSES/midi-synths](LICENSES/midi-synths).
The Emscripten, compiler-rt and musl notices already retained under
`src/common/editor/staffpad/licenses/` also cover the corresponding runtime parts.
Exact runtime and source archive hashes, build identities, and source locations
are in [config/midi-synth-runtime.json](config/midi-synth-runtime.json).
Run `node scripts/provision-midi-synths.mjs --sources` to acquire and verify the
preferred source archives, including the JavaScript wrapper source and upstream
build scripts. Rebuild libADLMIDI with the wrapper's pinned Emscripten toolchain
and `./build.sh nuked slim`; rebuild FluidSynth with its Emscripten CMake recipe
and libsndfile disabled. These upstream prebuilt bytes are authenticated by
hash; a byte-identical local rebuild is not claimed.

Soundscaper desktop installers bundle Surge XT 1.3.4 and Dexed 1.1.0 VST3
instruments, built from complete pinned preferred-source archives. Both select
GPL-3.0-or-later; their retained upstream and dependency notices are enumerated
in `config/soundscaper-professional-native-notices.json` and installed under
`licenses/professional-native/`. The acquisition register records archive and
extracted-tree identities. `scripts/lib/bundled-midi-instrument-build.ts` owns
the exact build profile and working-copy patches; acquire the corresponding
sources with `node scripts/provision-milestone-5-native-sources.mjs --source surge-xt --source dexed`.
Surge's factory data is included with its retained notices. These instruments
are available only for MIDI tracks and are enabled by default.

## Soundscaper professional-native desktop payload

OrbitAmp 0.10.1 is built as a VST3 effect from Darwin’s Cat’s pinned source and
the dependency archives in `config/milestone-5-native-source-acquisitions.json`.
The code is AGPL-3.0-only. Darwin’s Cat supplies the NAM captures and cabinet
impulse responses under separate terms that permit distribution in free,
GPL-compatible software with attribution. The installed notice inventory
includes those terms and the dependency notices. The build recipe in
`scripts/lib/bundled-orbitamp-build.ts` resolves the factory data relative to
the VST3 module so the packaged sounds travel with the plug-in.

Stable Soundscaper desktop packages carry a closed, target-specific notice
inventory under `licenses/professional-native/`. The exact filenames, byte
lengths, SHA-256 digests, source targets, and selected license arms are recorded
in [`config/soundscaper-professional-native-notices.json`](config/soundscaper-professional-native-notices.json):

- Surge XT 1.3.4 and its factory data — GPL-3.0-or-later and retained dependency notices; all Soundscaper targets
- Dexed 1.1.0 — GPL-3.0-or-later and retained dependency notices; all Soundscaper targets
- Electron 45.2.3 Node-API headers — MIT; all five targets
- JUCE 9.0.1 — AGPL-3.0-only selected; all five targets
- CLAP 1.2.4 — MIT; all five targets
- VST3 SDK 3.8.0 build 66 — MIT; all five targets
- FST 0.177.0 — GPL-3.0-or-later; VST2 compatibility headers, all five targets
- Vamp SDK 2.10.0 — BSD-3-Clause; all five targets
- ARA API 2.3.0 — Apache-2.0; all five targets
- ARA Library 2.3.0 — Apache-2.0; all five targets
- ASIO SDK 2.3.4 — GPL-3.0-only selected; Windows x64 and ARM64 only
- LADSPA SDK 1.17 — LGPL-2.1-or-later; Linux x64 and ARM64 only
- LV2 1.18.10 — ISC; Linux x64 and ARM64 only

The release edition of this document appends the complete authenticated native
license texts. They are published in this single document, with byte offsets and
SHA-256 digests in each product's CI compliance receipt, rather than as individual
native-notice release downloads. Installed packages retain the target-specific
notice files described above.

The single `sources.zip` release download contains the committed application
source, bundled-codec corresponding source, and exact ten authenticated native
SDK source archives. CI retains the per-target runtime manifests and a canonical
compliance receipt binding the native sources to all five packaged builds and
their source-authentication receipts. The native SDK inventory excludes
Framescaper video-codec archives. This checked technical
inventory does not claim legal, trademark, or patent clearance beyond the
recorded owner review.

## Legacy Cool Edit / Audition session format reference

The legacy `.ses` reader was developed using the binary format notes in
[`outhud/audition-ses-to-sesx-converter`](https://github.com/outhud/audition-ses-to-sesx-converter),
`ses2sesx.py`, Git blob `e99b702bec76fe52e7a7d9030016666652b7e730`.
Copyright (c) 2026 outhud; MIT. The [complete license](LICENSES/ses2sesx-MIT.txt)
is retained. Soundscaper implements its own bounded TypeScript reader and
project mapping; it does not bundle or execute the Python converter.
Independent format evidence and validation limits are recorded in
[the interoperability notes](docs/features/legacy-ses-import.md).

## Pro Tools session format reference

The native `.pts`, `.ptf` and `.ptx` audio reader uses wire-layout research from
[`zamaudio/ptformat`](https://github.com/zamaudio/ptformat), revision
`af15ee90825f59b84b9977591862cce96bb1d781`. Copyright (C) 2015–2019 Damien
Zammit and Robin Gareus; LGPL-2.1-or-later. The [complete upstream license](LICENSES/libptformat-LGPL-2.1.txt)
is retained. Soundscaper's bounded TypeScript reader is an original implementation
of the format facts; upstream C++ and regression session files are not bundled.
The optional [format audit](docs/features/pro-tools-import.md) downloads
digest-pinned reference sources and sessions, compiles a temporary reader,
compares audio cuts, and removes the temporary files.

## Audacity appearance previews

The Preferences theme illustration and clip-style SVGs are derived from Audacity
commit `16f2713979809abe7308b4e1e0d487afeece84f2` under GPL-3.0-only.
Copyright (C) 2021 MuseScore BVBA and others (theme illustration), and the Audacity
contributors (clip assets). [Source paths, modifications and original hashes](src/common/editor/ui/skins/previews/NOTICE.md)
are retained with the assets; [GPLv3 terms](LICENSES/GPL-3.0.txt) are bundled.

## Audacity selection cursors

The selection-edge PNG cursors are unmodified copies from Audacity commit
`16f2713979809abe7308b4e1e0d487afeece84f2`, copyright the Audacity contributors,
under GPL-3.0-only (the GPLv3 option of the default GPL-2.0-or-later terms).
[Source paths and original hashes](src/common/editor/ui/timeline/cursors/NOTICE.md)
are retained with the assets; [GPLv3 terms](LICENSES/GPL-3.0.txt) are bundled.

## Audacity-derived native audio effects

Parts of `src/common/editor/audacity-effects/` are JavaScript and TypeScript translations and adaptations of native effect implementations from Audacity 3.7.7, exact commit `5ef610ed23260d6d648175735bb16b32536eb30b`:

- source: <https://github.com/audacity/audacity/tree/Audacity-3.7.7>
- upstream license and notices: <https://github.com/audacity/audacity/blob/Audacity-3.7.7/LICENSE.txt>
- bundled GPLv3 terms: [`LICENSES/GPL-3.0.txt`](LICENSES/GPL-3.0.txt)

Audacity is distributed under GPLv3. Many individual source files are GPL-2.0-or-later; the GPLv3 option is selected for the adapted portions so they can be combined with this AGPLv3 application under section 13 of both licenses. The Audacity-derived portions remain governed by GPLv3. Upstream authorship, source paths, and modification notices are retained in the corresponding JavaScript source files.

Original code is copyright the Audacity Team and the individual authors named in the retained source-file headers. The SimpleCompressor portion retains its separate notice below.

The Filter Curve EQ envelope model and actual FIR response display in `filter-curve.ts` and `filter-curve-response.ts` also adapt `libraries/lib-builtin-effects/EqualizationCurvesList.cpp` and `src/effects/EqualizationPanel.cpp` at that same revision, retaining their authorship and GPLv3 notices. They share interpolation with the audio processor and support the browser curve editor's point controls.

The Graphic EQ fader board in `src/common/editor/ui/inspector/GraphicEqEditor.tsx` and its gesture controller in `src/common/editor/controller/effects/graphic-eq-gesture.ts` adapt the Audacity Team's `GraphicEqBoard.qml`, `GraphicEqFader.qml` and `GraphicEqGridLines.qml` from `src/effects/builtin_collection/graphiceq/` at exact commit `16f2713979809abe7308b4e1e0d487afeece84f2`, under GPLv3. The 2026 browser adaptation uses the vendored mixer faders, adds cancellable gestures and samples crossed bands between sparse pointer events.

The implementations were translated from C/C++ to JavaScript, separated from Audacity's application and UI construction, and integrated into the kw.media browser audio editor on 2026-07-13. The distributed source code is the preferred form for modification.

Audacity's Compressor and Limiter incorporate SimpleCompressor code:

- SimpleCompressor — Copyright © 2019 Daniel Rudrich; GPL-3.0-only; source: <https://github.com/DanielRudrich/SimpleCompressor>

The port deliberately includes no SoX/libsoxr, SoundTouch, or SBSMS code. Reverb is a repository-owned browser adaptation using a Schroeder topology, and all time/pitch processing uses the separately noticed StaffPad engine below.

The effect registry covers Audacity's menu-visible native processors and browser adaptations. Generate-menu modules (DTMF, Chirp, Noise, Silence, and Tone) and Analyze operations are implemented as separate editor operations rather than processor plug-ins.

## Audacity-derived waveform rendering

Parts of `src/common/editor/audacity-waveform-renderer.js`, the waveform-window adapters under `src/common/editor/design-system-adapters/`, `src/common/editor/controller/source/internal/waveform-gpu-geometry.ts`, and the canvas/recording-preview integration under `src/common/editor/ui/timeline/` are JavaScript and TypeScript translations and browser adaptations of Audacity waveform rendering at exact commit `4c177d436e48c1d20f231eada44035593cb26292`:

- source: <https://github.com/audacity/audacity/tree/4c177d436e48c1d20f231eada44035593cb26292>
- rendering-mode and sample-painter sources: `src/projectscene/view/tracksitemsview/au3/wavepainterutils.cpp`, `src/projectscene/view/tracksitemsview/au3/connectingdotspainter.cpp`, `src/projectscene/view/tracksitemsview/au3/samplespainterutils.cpp`, and `src/projectscene/view/tracksitemsview/au3/samplespainter.cpp`
- waveform-summary and bitmap-painter sources: `au3/libraries/au3-wave-track-paint/waveform/WaveDataCache.cpp` and `au3/libraries/au3-wave-track-paint/waveform/WaveBitmapCache.cpp`
- upstream license and notices: <https://github.com/audacity/audacity/blob/4c177d436e48c1d20f231eada44035593cb26292/LICENSE.txt>
- selected GPLv3 terms: [`LICENSES/GPL-3.0.txt`](LICENSES/GPL-3.0.txt)

The cited Audacity files are GPL-2.0-or-later. GPL-3.0-only is selected for the adapted portions so they can be combined with this AGPL-3.0-only application under section 13 of both licenses. The Audacity-derived portions remain governed by GPLv3. Original code is copyright the Audacity Team and the individual authors named in the upstream source headers; the waveform cache sources credit Dmitry Vedenko.

The implementation was translated from C++ to JavaScript, adapted from Audacity's cached bitmap and painter infrastructure to browser canvas rendering, and integrated into Soundscaper on 2026-07-16. The distributed JavaScript source is the preferred form for modification.

## Freesound-derived rainbow waveform coloring

The spectral-centroid analysis and rainbow color mapping in
`src/common/editor/frequency-waveform-analysis.ts` and
`src/common/editor/frequency-waveform-contract.ts` adapt Freesound's
`processing.py` waveform thumbnailer at exact commit
`ef5e42938c9ca4aace39d9d04b65752d161321e8`:

- source: <https://github.com/endolith/freesound-thumbnailer/blob/ef5e42938c9ca4aace39d9d04b65752d161321e8/processing.py>
- Copyright (C) 2008 MUSIC TECHNOLOGY GROUP (MTG), UNIVERSITAT POMPEU FABRA
- author: Bram de Jong
- upstream license: AGPL-3.0-or-later; AGPL version 3 is selected for this
  modified adaptation and its terms are bundled in [`LICENSE`](LICENSE)

The browser adaptation uses a centered Hann-window FFT, omits the first two
frequency bins, accumulates magnitude-weighted spectral centroids, maps the
result logarithmically from 100 Hz to 22,050 Hz through the retained four-color
palette, and paints silence dark gray. It replaces the upstream image and audio
toolkit pipeline with typed arrays, worker-side streaming analysis, cached
multiresolution summaries, and canvas rendering. It was integrated into
Soundscaper on 2026-09-23. The distributed TypeScript source is the preferred
form for modification.

## Audacity 4 parity and native AUP4 profile

The action-parity manifest, native AUP4 codec/profile implementation, compatibility fixtures, and StaffPad selection are pinned to Audacity commit `4c177d436e48c1d20f231eada44035593cb26292`:

- source: <https://github.com/audacity/audacity/tree/4c177d436e48c1d20f231eada44035593cb26292>
- AUP4 behavior sources: `au3/libraries/au3-project-file-io/ProjectSerializer.cpp`, `au3/libraries/au3-project-file-io/ProjectFileIO.cpp`, `au3/libraries/au3-project-file-io/SqliteSampleBlock.cpp`, and `au3/libraries/au3-realtime-effects/RealtimeEffectState.cpp`; native parameter names additionally follow the registered effect implementations under `src/effects/builtin_collection/` and `au3/libraries/au3-builtin-effects/`
- StaffPad source allowlist: `au3/libraries/au3-time-and-pitch`
- pinned Audacity-created fixtures: `src/project/tests/data/empty.aup4` SHA-256 `cb073217e4b224c4712c652d5559bc752e1d43df26114de6532fa2fb7c0def1d`, `src/project/tests/data/legacy_schema.aup4` SHA-256 `d726ad50c90df0472d567982e3706643799460e3bfb79256c30c9bd9431ef56b`, and the richer `src/trackedit/tests/data/testClipboard.aup4` SHA-256 `a8279b4573862579647b3826250d366af134ab9684fa20f409a03fd7227dba59`
- upstream license and notices: <https://github.com/audacity/audacity/blob/4c177d436e48c1d20f231eada44035593cb26292/LICENSE.txt>
- selected GPLv3 terms: [`LICENSES/GPL-3.0.txt`](LICENSES/GPL-3.0.txt)

`tests/fixtures/aup4-native-empty.js`, `tests/fixtures/aup4-native-legacy.js`, `tests/fixtures/aup4-native-rich.js`, `tests/fixtures/aup4-binary-xml-oracle.js`, and `tests/fixtures/aup4-sampleblock-oracle.js` contain the compressed Audacity-created empty/legacy/rich projects and compact interoperability data derived from the pinned Audacity sources. The rich fixture exercises two tracks, five clips, group state, stretch-to-tempo state, Float32 block reuse, and byte-exact Audacity-created summaries through an Audacity-created fixture → browser decode → browser write → browser reopen cycle. That fixture-codec audit does not execute Audacity's compiled native loader or writer. The separate compiled-native round-trip release gate is recorded as pending, with its required evidence, in `tests/fixtures/aup4-interop-gate.json`; `npm run audit:aup4-interop:release` fails closed until that evidence is produced. The browser codec is a clean JavaScript adaptation with typed opaque-node preservation; no QML, wxWidgets, or other `au3/` UI code is included.

## Audacity 3.7.9 native AUP3 export profile

The audio-only AUP3 writer is a clean TypeScript adaptation of project-file
behavior pinned to official Audacity 3.7.9 commit
`86d74c770974b25188ca2f23bcce47c1181bd08a`:

- source: <https://github.com/audacity/audacity/tree/86d74c770974b25188ca2f23bcce47c1181bd08a>
- AUP3 behavior sources: `libraries/lib-project-file-io/ProjectFileIO.cpp`,
  `libraries/lib-project-file-io/DBConnection.cpp`,
  `libraries/lib-project-file-io/ProjectSerializer.cpp`,
  `libraries/lib-project-file-io/SqliteSampleBlock.cpp`,
  `libraries/lib-wave-track/WaveClip.cpp`,
  `libraries/lib-numeric-formats/ProjectTimeSignature.cpp`,
  `libraries/lib-effects/Effect.cpp`,
  `libraries/lib-realtime-effects/RealtimeEffectState.cpp`,
  `libraries/lib-builtin-effects/BassTrebleBase.cpp`,
  `libraries/lib-builtin-effects/DistortionBase.cpp`,
  `libraries/lib-builtin-effects/PhaserBase.cpp`,
  `libraries/lib-builtin-effects/ReverbBase.cpp`,
  `libraries/lib-builtin-effects/WahWahBase.cpp`,
  `src/effects/Compressor.cpp`,
  `src/effects/Limiter.cpp`,
  `src/ProjectFileManager.cpp`,
  `src/tracks/ui/ChannelView.cpp`,
  `libraries/lib-project/ProjectFormatVersion.cpp`, and
  `libraries/lib-project/ProjectFormatVersion.h`
- upstream license and notices:
  <https://github.com/audacity/audacity/blob/86d74c770974b25188ca2f23bcce47c1181bd08a/LICENSE.txt>
- selected GPLv3 terms: [`LICENSES/GPL-3.0.txt`](LICENSES/GPL-3.0.txt)

The adaptation writes Audacity's 64-KiB-page, three-table `project`, `autosave`,
and `sampleblocks` SQLite profile with the `AUDY` application ID, packed 3.7 base
format version `0x03070000`, binary-XML project version `1.3.0`, and compatible
Float32 sample blocks and summaries. It reuses Soundscaper's project conversion
rather than any upstream UI code. AUP4-only binary blob fields have no field
token in the pinned Audacity 3 serializer; the AUP3 writer therefore removes
them and records that omission in its compatibility report instead of emitting
a stream Audacity 3 cannot decode. Effects whose opaque state depends on those
fields are omitted as a whole. The writer also retains only the seven built-in
effects that declare real-time support at the pinned revision; process-only
effects are omitted and reported rather than placed into a rack Audacity 3
cannot reproduce. No Audacity-created AUP3 fixture is redistributed for this
profile.

## Audacity 4 translation catalogs

Soundscaper can load selected user-interface translations from Audacity 4's Qt
TS catalogs. The catalogs are maintained by Audacity's translators through
Transifex and published by Audacity's translation workflow:

- upstream repository and workflow:
  <https://github.com/audacity/audacity/blob/master/.github/workflows/translate_tx_pull_to_s3.yml>
- upstream license: GNU GPL version 3, preserved as `LICENSE.txt` beside every
  published source artifact
- selected GPL terms for this distribution:
  [`LICENSES/GPL-3.0.txt`](LICENSES/GPL-3.0.txt)

The converted strings are committed source: one JSON catalog per locale at
`src/common/i18n/translations/<locale>.json`, generated by
`scripts/audacity-qt-translations.mjs` (`scripts/lib/audacity-committed-layer.mjs`)
and lazy-loaded by the runtime like the machine catalogs. Each catalog embeds
its own `provenance` object recording the exact upstream repository, head
commit, GitHub workflow run and artifact ID, source archive name, byte length
and SHA-256 digest, the `GPL-3.0-only` SPDX identifier, the upstream project
and commit-specific license URLs, the reviewed key-mapping version and digest,
and a stable modification notice. The same commit, artifact, and mapping
digest are also recorded in
[`src/common/i18n/translations/NOTICE.md`](src/common/i18n/translations/NOTICE.md),
alongside the licence text in
[`src/common/i18n/translations/LICENSE.txt`](src/common/i18n/translations/LICENSE.txt).
The GPL-3.0-only strings are combined with this AGPL-3.0-only application
under section 13 of both licences; the corresponding source for the
translated material is this repository itself, with the upstream artifact and
commit named in each catalog's provenance.

Soundscaper modifies the catalogs by selecting reviewed source/context/comment
mappings, excluding unfinished, vanished, obsolete, plural, fuzzy, ambiguous,
or brand-inappropriate entries, adapting reviewed placeholders and mnemonics,
and removing ellipsis punctuation from displayed translations. The resulting
per-locale JSON packs contain only strings mapped to Soundscaper catalog keys;
they are not complete Audacity catalogs. Audacity and its translators retain
copyright in the upstream translations, and those derived packs remain under
GPLv3. Soundscaper is not affiliated with or endorsed by Audacity or Muse Group.

The credential-free conversion job uses `saxes` 6.0.0 (ISC) and its
`xmlchars` 2.2.0 dependency (MIT) to parse Qt TS XML. They also parse native After Effects AEPX import data and are included in the
Motionscaper browser and desktop renderer bundles. Their package sources and license texts
are available from <https://github.com/lddubeau/saxes/tree/v6.0.0> and
<https://github.com/lddubeau/xmlchars/tree/v2.2.0>.

## StaffPad time-and-pitch WebAssembly

The committed scalar, single-threaded StaffPad module and its preferred source are in `src/common/editor/staffpad/`:

- Audacity revision: `4c177d436e48c1d20f231eada44035593cb26292`; GPL-2.0-or-later with GPLv3 selected for this distribution
- PFFFT revision: `09796885cd5b`; archive SHA-256 `fdc80563de8c31d6380886bc1ba0ffb897abde58611707ac94eb8edab850cbb`; UCAR/NCAR permissive license
- Audacity/Muse dependency patch: muse_deps revision `adcefed921921cb090110b4a71a91966c1306889`; patch SHA-256 `e1e44efe52192f9ae919442a8a282b32679ed94d8a6351b084f7a3a4d07e613c`
- Emscripten toolchain/runtime: `3.1.64`, including the retained musl, libc++, libc++abi, and compiler-rt notices
- committed `staffpad.wasm` SHA-256: `6b7e3fa86ddd90ddd6c358cf431742bd890fb76354509aa5732e4d3686791b7b`

The exact allowlist, per-file hashes, imports, exports, toolchain image, modifications, and license-file hashes are recorded in [`source-manifest.json`](src/common/editor/staffpad/source-manifest.json). Detailed notices are in [`NOTICE.md`](src/common/editor/staffpad/NOTICE.md). Rebuild with `npm run build:staffpad`; verify sources, binary imports, the absence of prohibited library symbols, and the artifact hash with `npm run audit:staffpad`.

Audacity is a registered trademark. This project is not affiliated with or endorsed by the Audacity project or Muse Group.

## OpenCORE AMR 0.1.6 and VisualOn AMR-WB 0.1.3 WebAssembly

The standalone desktop AMR module uses the Apache-2.0 OpenCORE AMR
implementation for AMR-NB encode/decode and AMR-WB decode, and the Apache-2.0
VisualOn implementation for AMR-WB encode. The license and both upstream
NOTICE files are retained in `src/common/editor/amr/licenses/` and delivered
under `licenses/codecs/amr/`. The desktop corresponding-source bundle
contains the original archives and the pinned Emscripten 3.1.64 build route.
AMR-WB+ reference sources and binaries are outside the packaged codec closure.

## LibRaw 0.22.2 WebAssembly

Lightscaper's optional RAW decoder uses LibRaw 0.22.2 at revision
`b93f6e45c194f5df9b02a43b1af9a54b4f41f33f`, selecting LGPL-2.1 from
upstream's LGPL-2.1/CDDL-1.0 dual license. The unmodified upstream source
archive is retained in `runtime-assets/libraw/0.22.2/` with SHA-256
`de86b035655accff8d4010f1a221fdf50d353cb7b1422ba26f14a0db92612cfa`.
The [complete notice](src/common/editor/raw/NOTICE.md) retains upstream
copyrights, both license texts, and Emscripten 3.1.64 support-library notices.
The [source/build manifest](config/lightscaper-libraw-runtime-manifest.json)
pins source, bridge, binary, compiler image, memory and ABI inventories.
The AGPL-3.0-only bridge provides bounded, memory-only neutral linear RGB16
decode and embedded-preview extraction. Optional JPEG/zlib/LCMS libraries,
RawSpeed, Adobe DNG SDK, external demosaic packs, threads and SIMD are excluded.
The [build/source guide](docs/architecture/lightscaper-raw-decoder.md) explains
reproduction and corresponding-source packaging. Runtime assets must be served
outside the Pages bundle with their corresponding source. This foundation
does not claim external runtime publication or completed RAW import UI.

## libFLAC 1.5.0 WebAssembly

Soundscaper distributes one exact memory-only Emscripten build of libFLAC
1.5.0 under the BSD-3-Clause license in the Web and Electron renderer. The same
bytes are also staged as the desktop bundled `.flac` encode/decode provider on
Linux x64/ARM64, macOS ARM64, and Windows x64/ARM64. macOS x64 is unsupported.

- upstream: <https://github.com/xiph/flac/tree/1.5.0>
- pinned commit: `1507800de4b70e21be71f38caa0d9079d0bc6e45`
- source archive SHA-256: `f2c1c76592a82ffff8413ba3c4a1299b6c7ab06c734dee03fd88630485c2b920`
- retained license: [`licenses/FLAC.txt`](src/common/editor/flac/licenses/FLAC.txt)
- detailed notice: [`NOTICE.md`](src/common/editor/flac/NOTICE.md)
- source/build manifest: [`source-manifest.json`](src/common/editor/flac/source-manifest.json)
- exact `flac.wasm`: 153,076 bytes; SHA-256 `0f703571f95e37c24ad68577163ea56b4a9dd7d5576760700b482369e924f986`

The build contains the libFLAC stream encoder/decoder core and exposes only a
bounded memory ABI. File access, Ogg framing, metadata mutation,
architecture-specific SIMD, and threads are disabled. Desktop staging and
startup recheck the artifact length and digest, and startup runs an
encode/decode canary before registering the provider. The decoder validates
bounded STREAMINFO geometry and relies on libFLAC's frame CRC and stream MD5
checks. Encoding clamps float32 input to the unit PCM range and quantizes it to
signed 24-bit PCM; the resulting FLAC is lossless over that explicit integer
representation, not float-exact. The BSD-3-Clause license and technical review
do not establish absence of patent exposure or patent clearance.

## libopus 1.6.1 and libogg 1.3.6 WebAssembly

Soundscaper distributes one exact memory-only Emscripten build of libopus
1.6.1 and libogg 1.3.6 in the Web and Electron renderer. The same bytes are also
staged as the desktop bundled Ogg Opus encode/decode provider on Linux
x64/ARM64, macOS ARM64, and Windows x64/ARM64. macOS x64 is unsupported.

- libopus upstream: <https://github.com/xiph/opus/tree/v1.6.1>
- pinned libopus commit: `22244de5a79bd1d6d623c32e72bf1954b56235be`
- libopus source archive SHA-256: `6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1`
- libogg upstream: <https://github.com/xiph/ogg/tree/v1.3.6>
- pinned libogg commit: `be05b13e98b048f0b5a0f5fa8ce514d56db5f822`
- libogg source archive SHA-256: `5c8253428e181840cd20d41f3ca16557a9cc04bad4a3d04cce84808677fa1061`
- retained terms: [`OPUS.txt`](src/common/editor/opus/licenses/OPUS.txt) and
  [`OGG.txt`](src/common/editor/opus/licenses/OGG.txt)
- detailed notice: [`NOTICE.md`](src/common/editor/opus/NOTICE.md)
- source/build manifest: [`source-manifest.json`](src/common/editor/opus/source-manifest.json)
- exact `opus.wasm`: 385,914 bytes; SHA-256
  `c972c5019a7f56dfe9c712cb15c25ebb54b55b16b19b3b99a5b02c31ef311685`

The admitted public profile is Ogg Opus at the mandatory 48 kHz presentation
rate, mapping family 0 mono or stereo, zero output gain, fixed 20 ms packets,
and 16–256 kbit/s encoding. A strict bounded parser verifies Ogg CRC, serial,
sequence, lacing, continuation, BOS/EOS, OpusHead/OpusTags, packet duration,
pre-skip, and final granule trimming. Valid wider profiles fall through;
malformed streams are terminal. Staging and startup independently recheck the
artifact length and digest, and startup runs a lossy encode/parse/decode canary.
Opus preserves the declared frame geometry through pre-skip and final-granule
trimming but is not sample-exact.

The libopus license notice records upstream royalty-free patent-license
disclosures from Xiph.Org, Microsoft, and Broadcom. Those disclosures, the
BSD-style copyright licenses, and this technical review do not establish patent
clearance or non-infringement for any use or territory.

## libsamplerate 0.2.2 sample-rate conversion WebAssembly

The Web and Electron renderers use libsamplerate's streaming sinc converter for clip and track format rewrites and video audio delivery. The BSD-2-Clause [license](LICENSES/libsamplerate/COPYING) and [source manifest](src/common/editor/sample-rate/native/source-manifest.json) identify the exact upstream archive, compiler image, wrapper and embedded module. Run `npm run audit:sample-rate -- --rebuild` to reproduce the module.

## libebur128 1.2.6 K-weighting WebAssembly

The Web and Electron renderers use libebur128's K-weighting filter for live and programme metering. The source retains libebur128's [MIT license](LICENSES/libebur128/COPYING) and the bundled [BSD queue notice](LICENSES/libebur128/queue.txt). The [source manifest](src/common/editor/ebu-r128/native/source-manifest.json) pins the archive, wrapper, compiler image and embedded module. Run `npm run audit:ebu-weighting -- --rebuild` to reproduce the module.

## libltc 1.3.2 timecode WebAssembly

Soundscaper uses libltc to pack LTC frames and decode incoming LTC audio. The [license texts and exact corresponding source](LICENSES/libltc/) ship with the desktop notices. The web build publishes the same source archive at `/source/ltc/libltc-1.3.2-source.zip`. [The source manifest](src/common/editor/ltc/native/source-manifest.json) pins the archive, wrapper, compiler image and embedded module. Run `npm run audit:ltc -- --rebuild` to reproduce the module.

## libogg 1.3.6 export metadata WebAssembly

The Web and Electron renderers use a separate libogg slice for Ogg comment pagination, page validation and checksums when adding export metadata. It uses the same pinned upstream source and [BSD-3-Clause license](src/common/editor/opus/licenses/OGG.txt) as the audio codec payloads. The [source manifest](src/common/editor/ogg/native/source-manifest.json) pins the build inputs, compiler image and embedded module. Run `npm run audit:ogg-metadata -- --rebuild` to reproduce the module.

## libvorbis 1.3.7 and libogg 1.3.6 WebAssembly

Soundscaper distributes one exact memory-only Emscripten build of libvorbis
1.3.7 and libogg 1.3.6 under their retained BSD-style terms in the Web and
Electron renderer. The same bytes are also staged as the desktop bundled Ogg
Vorbis encode/decode provider on Linux x64/ARM64, macOS ARM64, and Windows
x64/ARM64. macOS x64 is unsupported.

- libvorbis upstream: <https://gitlab.xiph.org/xiph/vorbis/-/tree/v1.3.7>
- pinned libvorbis commit: `0657aee69dec8508a0011f47f3b69d7538e9d262`
- libvorbis source archive SHA-256: `b33cc4934322bcbf6efcbacf49e3ca01aadbea4114ec9589d1b1e9d20f72954b`
- libogg upstream: <https://gitlab.xiph.org/xiph/ogg/-/tree/v1.3.6>
- pinned libogg commit: `be05b13e98b048f0b5a0f5fa8ce514d56db5f822`
- libogg source archive SHA-256: `5c8253428e181840cd20d41f3ca16557a9cc04bad4a3d04cce84808677fa1061`
- retained terms: [`VORBIS.txt`](src/common/editor/vorbis/licenses/VORBIS.txt) and
  [`OGG.txt`](src/common/editor/vorbis/licenses/OGG.txt)
- detailed notice: [`NOTICE.md`](src/common/editor/vorbis/NOTICE.md)
- source/build manifest: [`source-manifest.json`](src/common/editor/vorbis/source-manifest.json)
- exact `vorbis.wasm`: 523,227 bytes; SHA-256
  `c03037c33f35dbf85e1e963058156399b995b2dedb5479f6eb3f3b30148eeee5`

The admitted public profile is a single Ogg Vorbis logical stream, mono or
stereo, at the contract's 8–192 kHz sample rates with integer quality settings
0–10. A strict bounded parser validates Ogg framing, CRC, continuity, headers,
comments, granules, EOS, and source geometry before libvorbisfile independently
probes and decodes the stream. Valid wider profiles fall through; malformed
streams are terminal. Staging and startup independently recheck the artifact
length and digest, and startup runs a lossy encode/parse/probe/decode canary.
Vorbis preserves decoded frame geometry but is not sample-exact. The BSD-style
copyright licenses and this technical review do not establish patent clearance
or non-infringement for any use or territory.

## LAME 4.0 WebAssembly

Soundscaper distributes one exact Emscripten build of the LAME 4.0
`libmp3lame` encoder under LGPL-2.0-or-later terms in the Web and Electron
renderer. The same bytes are also staged as the desktop bundled MP3 encode
provider on Linux x64/ARM64, macOS ARM64, and Windows x64/ARM64. macOS x64 is
unsupported. No LAME decoder, command-line frontend, filesystem, network,
thread, SIMD, or VBR support is included.

- official upstream release: <https://lame.sourceforge.io/>
- exact source archive: <https://downloads.sourceforge.net/project/lame/lame/4.0/lame-4.0.tar.gz>
- source archive SHA-256:
  `3df5124d5ad3a98312ffd7ba6a9b36230e4f8a3e66d3ce0f425e336c32d216eb`
- retained terms: [`LAME.txt`](src/common/editor/lame/licenses/LAME.txt) and
  [`LGPL-2.0.txt`](src/common/editor/lame/licenses/LGPL-2.0.txt)
- detailed notice: [`NOTICE.md`](src/common/editor/lame/NOTICE.md)
- source/build manifest: [`source-manifest.json`](src/common/editor/lame/source-manifest.json)
- exact `lame.wasm`: 213,293 bytes; SHA-256
  `d624f2202ce5a560ca38bc156cb80441fe93ec799e59a35d0f9379a990256123`

The admitted profile is MPEG-1 Layer III CBR at 32, 44.1, or 48 kHz, mono or
stereo, for the exact bitrate tuples accepted by the request preflight. A
strict bounded MPEG inspector validates every output frame and requires the
LAME gapless delay/padding tag. Run `npm run build:lame` to reproduce the
artifact and `npm run audit:lame` to recheck source identity, retained terms,
archive members, build constraints, WebAssembly authority, memory limits, and
the encode/decode canary. LAME-to-mpg123 interoperability tests verify the
decoded frame count and a bounded lossy signal-to-noise floor. These license,
identity, and technical checks do not establish patent clearance or
non-infringement for any use or territory.

## mpg123 1.33.7 WebAssembly

Soundscaper distributes one exact memory-fed Emscripten build of the reusable
libmpg123 decoder from mpg123 1.33.7 under LGPL-2.1-only terms in the Web and
Electron renderer. The same bytes are also staged as the desktop bundled
MPEG-1 Layer II (MP2) and Layer III (MP3) decode provider on Linux x64/ARM64,
macOS ARM64, and Windows x64/ARM64. macOS x64 is unsupported. No mpg123 encoder
is included.

- official upstream release: <https://www.mpg123.de/download.shtml>
- source archive SHA-256:
  `31d0e35a4ca567ec9b5ebda6c3062bb4435d6d3eacd6ef0d95cadd7854dc03ee`
- detached signature SHA-256:
  `48037de26dd56d479b5a54d91ba301d9958476bd03c1b135ee183c3b23c2793c`
- published signing-key fingerprint:
  `D021 FF8E CF4B E097 19D6 1A27 231C 4CBC 60D5 CAFE`
- retained terms: [`MPG123.txt`](src/common/editor/mpg123/licenses/MPG123.txt)
- detailed notice: [`NOTICE.md`](src/common/editor/mpg123/NOTICE.md)
- source/build manifest: [`source-manifest.json`](src/common/editor/mpg123/source-manifest.json)
- exact `mpg123.wasm`: 172,329 bytes; SHA-256
  `d2b5686a16141ec97dbeb4e4f2a1ce28b756dd3eaf6438b31379356c8dd958ae`

The build contains only the reusable libmpg123 memory-feed path and finite
interleaved float32 output. It contains no CLI, filesystem or network reader,
audio output, encoder, thread support, or SIMD implementation. The exact
Emscripten 3.1.64 build requires GnuPG to verify the official detached
signature and signing-key fingerprint before compilation. Run
`npm run build:mpg123` to reproduce it and `npm run audit:mpg123` to recheck
source, local files, archive members, imports, exports, memory limits, digest,
and the MP2/MP3 startup canaries.

The admitted public profile is raw MPEG-1 Layer II or III audio at 32, 44.1, or
48 kHz, mono or stereo. A strict bounded inspector checks every frame and exact
sample geometry; LAME Xing/Info delay and padding are honored when present.
Standards-valid lower MPEG versions, CRC-protected streams, tags, chained
geometry, and other unreviewed metadata profiles fall through to the next
provider. Malformed framing, bounds, or contradictory declared geometry fail
terminally. Stock mpg123/LAME and TwoLAME interoperability fixtures verify
exact decoded frame counts and PCM digests. Upstream's patent discussion is
explicitly not legal advice; the LGPL terms, technical review, and
interoperability results do not establish patent clearance or non-infringement
for any use or territory.

## Built-in WMA codec

Soundscaper includes a dedicated WebAssembly module built using the ASF and
WMA components of FFmpeg 9.0.3. FFmpeg is copyright its developers and
contributors. These components are licensed under LGPL-2.1-or-later.
[Notice and license](src/common/editor/wma/NOTICE.md).

Desktop releases include the pinned source under the bundled-codec
corresponding-source archive. The web deployment provides the [WMA source
archive](https://soundscaper.org/source/wma/130164aaff5da4bbc064d9795daee4b808b9c0cfe07896d3fd3e56a225181b1c.zip).
Both contain the source, wrapper, build recipe, and replacement instructions.

## TwoLAME 0.4.0 WebAssembly

Soundscaper distributes one exact Emscripten build of the TwoLAME 0.4.0
MPEG-1 Layer II encoder under LGPL-2.1-or-later terms in the Web and Electron
renderer. The same bytes are also staged as the desktop bundled MP2 encode
provider on Linux x64/ARM64, macOS ARM64, and Windows x64/ARM64. macOS x64 is
unsupported. No decoder, command-line frontend, filesystem, network, thread,
SIMD, or VBR support is included.

- official upstream release: <https://www.twolame.org/>
- exact source archive: <https://downloads.sourceforge.net/project/twolame/twolame/0.4.0/twolame-0.4.0.tar.gz>
- source archive SHA-256:
  `cc35424f6019a88c6f52570b63e1baf50f62963a3eac52a03a800bb070d7c87d`
- retained terms: [`TWOLAME.txt`](src/common/editor/twolame/licenses/TWOLAME.txt)
- detailed notice: [`NOTICE.md`](src/common/editor/twolame/NOTICE.md)
- source/build manifest: [`source-manifest.json`](src/common/editor/twolame/source-manifest.json)
- exact `twolame.wasm`: 146,820 bytes; SHA-256
  `b4b166bed688504b548adcee02cda391d4d8b25a44aec914c3fe1082f466ed1b`

The admitted profile is MPEG-1 Layer II CBR at 32, 44.1, or 48 kHz, mono or
stereo, for the exact bitrate tuples accepted by request preflight. TwoLAME
quantizes finite float input to signed 16-bit PCM and pads a final partial
1,152-sample frame; its output is therefore neither lossless nor gapless.
Run `npm run build:twolame` to reproduce the artifact and
`npm run audit:twolame` to recheck its closed authority and evidence. Stock
TwoLAME-to-mpg123 tests verify structural framing and a bounded lossy
signal-to-noise floor. These checks do not establish patent clearance or
non-infringement for any use or territory.

## WavPack 5.9.0 WebAssembly

Soundscaper distributes one exact Emscripten build of WavPack 5.9.0 under the
BSD-3-Clause license. It supports persisted float32 PCM chunks in the Web and
Electron renderer and is also staged unchanged as the desktop bundled
float32 `.wv` encode/decode provider on Linux x64/ARM64, macOS ARM64, and
Windows x64/ARM64. macOS x64 is unsupported.

- upstream: <https://github.com/dbry/WavPack/tree/5.9.0>
- pinned commit: `5803634a030e2a11dba602ba057b89cc34486c67`
- retained license: [`licenses/WAVPACK.txt`](src/common/editor/wavpack/licenses/WAVPACK.txt)
- detailed notice: [`NOTICE.md`](src/common/editor/wavpack/NOTICE.md)
- source/build manifest: [`source-manifest.json`](src/common/editor/wavpack/source-manifest.json)
- exact `wavpack.wasm`: 145,537 bytes; SHA-256 `c547aca2d5584d643cea4a9d856f9672b9f621fae518ef99444d94500c31f908`

The source and binary audit pins every compiled upstream file, the local
in-memory ABI bridge, the Emscripten 3.1.64 toolchain, imports, exports, memory
limits, license files, and exact artifact hash. Desktop staging rechecks the
regular file, byte length, and SHA-256; startup rechecks byte length and SHA-256
and requires an encode/parse/decode canary before registering the provider. The
desktop provider accepts only lossless float32 WavPack encode/decode, one to
eight channels, 8–192 kHz, and compression level 2, which maps to the reviewed
`CONFIG_FAST_FLAG` ABI. Its strict parser bounds blocks, frames, metadata,
channels, and output and rejects unsupported profiles, correction streams,
extensions, malformed geometry, truncation, and checksum faults.

An independent implementation check built stock WavPack 5.9.0 `wvunpack` from
the same pinned upstream commit and decoded a 1,240,560-byte, three-channel,
48 kHz multi-block `.wv` emitted by this provider. The 2,362,380-byte decoded
float32 result matched the expected raw PCM at SHA-256
`b7f8cd1d8e1a00374f618587eb2c5872fcd250d8686c9cbda0b46e00003ea40f`.
That is a narrow stock-decoder interoperability witness, not qualification of
other WavPack versions, profiles, platforms, or producers. The BSD-3-Clause
license, exact review, and interoperability result do not establish absence of
patent exposure or patent clearance.

## FFmpeg 9.0.3 standalone AC-3 WebAssembly

Soundscaper desktop distributes one audited FFmpeg 9.0.3 AC-3-only WebAssembly
module under LGPL-2.1-or-later. The source and notices are under
`src/common/editor/ac3/`. The desktop corresponding-source archive contains
upstream source, the signed release evidence, the wrapper, and the rebuild
instructions. The module handles baseline A/52 syncframes through a bounded PCM
interface. It has no application FFmpeg command line, container parser, or
E-AC-3 codec capability.

## Built-in legacy audio WebAssembly

Soundscaper and Framescaper browser and desktop renderers use a restricted
FFmpeg 9.0.3 module under LGPL-2.1-or-later for the standalone audio profiles
listed in its [source manifest](src/common/editor/legacy-audio/source-manifest.json).
The [notice](src/common/editor/legacy-audio/NOTICE.md) records the source, license,
and archive location. The corresponding-source ZIP at
`source/legacy-audio/<WASM SHA-256>.zip` includes the signed upstream release,
build recipe, AAC-LC and MPEG audio patches, wrapper, license, and
replacement instructions.

## Built-in Musepack WebAssembly

Soundscaper and Framescaper use the r475 Musepack libraries and the mpcenc frame
pipeline. libmpcdec is BSD-3-Clause. The encoder components are
LGPL-2.1-or-later. See the [Musepack notice](src/common/editor/musepack/NOTICE.md)
and [source manifest](src/common/editor/musepack/source-manifest.json) for authorship,
source pins and licenses.

The [corresponding-source archive](https://soundscaper.org/source/musepack/a7d9f84aba93be3506a1acded4bb332335ae36c7863d8696a34ea976f273d0b5.zip)
is staged with the browser and desktop renderer at the same relative path.
It includes the pinned source, adapters, patch, rebuild recipe and licenses.

## Monkey’s Audio encoder WebAssembly

Soundscaper and Framescaper use the Monkey’s Audio SDK 13.51 under the
3-Clause BSD license. MACLib includes code derived from the RSA Data Security,
Inc. MD5 Message-Digest Algorithm for the APE file checksum. Web and desktop
renderer distributions include the complete component and toolchain notices
at `source/ape/<WASM SHA-256>/`. The [component notice](src/common/editor/ape/NOTICE.md)
and [source manifest](src/common/editor/ape/source-manifest.json) identify the
exact archive, license texts, wrapper, and reproducible build recipe.

## Framescaper legacy video WebAssembly

Framescaper browser and desktop renderer builds use a restricted FFmpeg 9.0.3
module under LGPL-2.1-or-later for the legacy video profiles listed in its
[source manifest](src/common/editor/wmv/source-manifest.json). The VP9
editing-copy encoder uses libvpx 1.16.0 under BSD-3-Clause with its additional
patent grant. The [legacy video notice](src/common/editor/wmv/NOTICE.md) records
the exact sources, licenses and rebuild instructions.

The [corresponding-source archive](https://framescaper.org/source/wmv/1fd4fc1b31095da62df4e6ff196b73b223511bb8865d0fda0eb66e323396585e.zip)
is staged with the browser and desktop renderer at the same relative path.
It includes the signed FFmpeg release, wrapper, license, build recipe, and
rebuild and replacement instructions.

## Retained legacy FFmpeg WebAssembly publication and audit tooling

The upstream single-thread `@ffmpeg/core` 0.12.10 package, the MIT-licensed
`@ffmpeg/ffmpeg` 0.12.15 wrapper, and its `@ffmpeg/types` 0.12.4 definitions
are now development-only dependencies retained for historical publication
manifests, audit tooling, fixtures, and development parity checks. They are not
members of the npm production closure. The production browser bundle audit
rejects the packages, core JavaScript or WebAssembly, runtime loader, asset URL,
and legacy cache seam; no browser or desktop application artifact imports,
packages, publishes, or fetches this core. The combined core remains
GPL-2.0-or-later, so its exact provenance and terms remain recorded while the
legacy evidence is retained.

- package source and build scripts: <https://github.com/ffmpegwasm/ffmpeg.wasm/tree/v12.15>
- npm source archive: <https://registry.npmjs.org/@ffmpeg/core/-/core-0.12.10.tgz>
- npm archive integrity: `sha512-dzNplnn2Nxle2c2i2rrDhqcB19q9cglCkWnoMTDN9Q9l3PvdjZWd1HfSPjCNWc/p8Q3CT+Es9fWOR0UhAeYQZA==`
- Emscripten compiler/runtime reported by the artifact: `3.1.40` (`5c27e79dd0a9c4e27ef2326841698cdd4f6b5784`)
- packaged ESM `ffmpeg-core.wasm` SHA-256: `9f57947a5bd530d8f00c5b3f2cb2a3492faa7e5d823315342d6a8656d0a6b7b7`
- packaged ESM `ffmpeg-core.js` SHA-256: `67a48f11645f85439f3fde4f2119042c16b374b910206b7a7a24f342e28dcae3`

The exact configuration string embedded in the shipped core is:

```text
--target-os=none --arch=x86_32 --enable-cross-compile --disable-asm --disable-stripping --disable-programs --disable-doc --disable-debug --disable-runtime-cpudetect --disable-autodetect --nm=emnm --ar=emar --ranlib=emranlib --cc=emcc --cxx=em++ --objcc=emcc --dep-cc=emcc --extra-cflags='-I/opt/include -O3 -msimd128' --extra-cxxflags='-I/opt/include -O3 -msimd128' --disable-pthreads --disable-w32threads --disable-os2threads --enable-gpl --enable-libx264 --enable-libx265 --enable-libvpx --enable-libmp3lame --enable-libtheora --enable-libvorbis --enable-libopus --enable-zlib --enable-libwebp --enable-libfreetype --enable-libfribidi --enable-libass --enable-libzimg
```

That upstream build enables GPL components and the following separately licensed libraries: x264 and x265 (GPL-2.0-or-later), libvpx (BSD-3-Clause), LAME (LGPL-2.0-or-later), libtheora and libvorbis (BSD-3-Clause), libopus (BSD-3-Clause), zlib (Zlib), libwebp (BSD-3-Clause), FreeType (FTL or GPL-2.0-only), FriBidi (LGPL-2.1-or-later), libass (ISC), and zimg (WTFPL-2.0). The upstream build recipe identifies their licenses and preferred source locations, but fetches dependency sources during the build and does not vendor the exact complete source snapshot used for the npm core. This missing provenance blocks any future reactivation of the legacy publication tooling. The combined core is offered under GPL-2.0-or-later; the repository's AGPL-3.0-only application is compatible with that selected GPL option.

The npm core artifacts themselves are unpatched. Historical integration modules
and tests remain reviewable in the repository, but current browser composition
uses dedicated codec modules, browser WebCodecs, and a dedicated container
writer. The production build gate scans every emitted browser file and service
worker after static and offline-shell generation and fails if the wrapper, core,
core asset names, loader, public runtime URL, or cache namespace re-enters the
artifact.

`desktop/ffmpeg-corresponding-source.json` currently pins an FFmpeg source
archive and the `v12.15` ffmpeg.wasm build-source archive. It does not inventory
or pin complete corresponding source for every enabled external library.
The retained legacy publication tooling validates those descriptors, and the
checked-in runtime policy manifest hashes them to reject provenance drift, but
neither check establishes corresponding-source completeness. Any future
reactivation therefore remains blocked by the licensing matrix. The descriptor
name is historical; neither it nor its referenced archives are copied into a
browser bundle, desktop package, or desktop release set.

## libsndfile 1.2.2

The standalone desktop PCM and Dialogic VOX helper links libsndfile under
LGPL-2.1-or-later. Each desktop package includes the pinned upstream archive,
frontend source, the WAV cue label patch, and rebuild instructions in
`licenses/sndfile/`. [Native libsndfile notice](native/sndfile-tool/NOTICE)

The WebAssembly codec uses the same upstream source and license for audio
import and export on Web and Desktop. The About dialog links to the archive
with upstream sources, license texts, and the WebAssembly rebuild recipe.
[libsndfile WebAssembly notice](src/common/editor/sndfile/NOTICE.md)

## Standalone FDK AAC 2.0.3 desktop codec

Soundscaper and Framescaper desktop packages include a standalone executable
built with the upstream FDK AAC v2.0.3 source and an MIT-licensed frontend.
The command-line interface exchanges AAC-LC or HE-AAC v1 ADTS and float32 PCM.
The frontend and its change history are in
[`native/fdk-aac-tool`](native/fdk-aac-tool/README.md).
Every package includes the complete hash-pinned FDK source archive, the
frontend, build files, and both licenses in `licenses/fdk-aac`.
The FDK software license provides no patent grant.

## Desktop codec execution and external FFmpeg

The desktop build has a separate application codec composition. Its renderer
audit, staging gate, application-resource gate, and release-inventory gate
reject application-supplied FFmpeg and libav executables or libraries, the
`@ffmpeg/core` JavaScript and WebAssembly payload, and the historical static
FFmpeg media host. Desktop distribution includes the separately authenticated AC-3-only module
described above. The general-purpose FFmpeg runtime stays outside the package.

Electron itself is a distinct framework dependency. Stock Electron 45.2.3
includes a Chromium `libffmpeg` media library with proprietary codec support.
Desktop packaging sets electron-builder's `downloadAlternateFFmpeg` option so
the stock library is replaced with Electron's matching alternate release asset,
which upstream intends to omit proprietary codec support. Every packaged
library is then checked by
[`scripts/lib/electron-alternate-ffmpeg.mjs`](scripts/lib/electron-alternate-ffmpeg.mjs)
against
[`config/electron-alternate-ffmpeg-manifest.json`](config/electron-alternate-ffmpeg-manifest.json):

- Linux x64 and ARM64 use `libffmpeg.so`;
- macOS ARM64 uses `libffmpeg.dylib`; macOS x64 is unsupported and has no row;
- Windows x64 and ARM64 use `ffmpeg.dll`.

That manifest binds Electron 45.2.3, the exact five release-archive names and
archive SHA-256 values, and each unpacked library's byte length and SHA-256.
The after-pack verifier re-hashes the exact framework location before final
package assembly. The library remains part of Electron/Chromium and its notices; it
is not a Soundscaper codec-provider tier, is not invoked through the desktop
codec broker, and is not a separately distributed Soundscaper runtime. The
alternate asset name, upstream intent, and digest verification do not prove a
complete enabled-codec inventory, codec behavior, absence of patent exposure,
or patent clearance.

The maintained first-party PCM container readers remain application source.
The shipped desktop composition includes the exact FLAC, Ogg Opus, Ogg
Vorbis, WavPack, mpg123, LAME, TwoLAME, AC-3, WMA, and AMR WebAssembly providers.
Operating-system codecs remain limited to their separately verified exact
target profiles.

As the final provider tier, the desktop application may execute an FFmpeg
program already installed on the user's system after bounded discovery or an
explicit file choice. With explicit confirmation it may ask Windows Package
Manager or Homebrew to install FFmpeg into the user's system package-manager
prefix. The confirmed package-manager process performs any network fetch and
system installation; Soundscaper does not itself fetch or copy FFmpeg bytes,
package them, sublicense them, or redistribute that external executable or its
libraries; it is separate from Electron's packaged alternate framework
library. The discovery, probe,
version-admission, and bounded command contracts do not establish codec
conformance for every accepted version, availability on any platform, or
patent clearance for any codec, provider, use, or territory.

## Boost.Multiprecision exact-retime build headers

Boost.Multiprecision 1.92.0 is pinned as build-only C++20 header input for the
candidate exact video-retime ordinal executor. It is distributed under the
Boost Software License 1.0 (BSL-1.0). The official source archive is
<https://archives.boost.io/release/1.92.0/source/boost_1_92_0.tar.bz2> (199,030,664
bytes; SHA-256 `5c1d40cb8e19adbf740a4ec2da35b3e58f3f5804b1dce44deb53df72193cbc6c`).

[`config/boost-multiprecision-source-manifest.json`](config/boost-multiprecision-source-manifest.json)
pins the conservative 254-file syntactic include closure rooted at
`boost/multiprecision/cpp_int.hpp`. The closure is compile-time source, not a
separately loaded runtime binary, and its presence does not claim that any
native media-host or OpenFX-host payload has been built, self-tested, or
shipped.

## Framescaper native media-host source closure

The Framescaper media-host build pins FFmpeg 9.0.1 “Lei” from
<https://ffmpeg.org/releases/ffmpeg-9.0.1.tar.xz> (12,036,420 bytes; SHA-256
`cf38e0e28c7e5605942c4a77755349b0145804a397af37eb1fb4c77cb237f635`).
FFmpeg is available under LGPL-2.1-or-later, or GPL-2.0-or-later when GPL
components are enabled. The target-native recipe selects GPL-2.0-or-later,
disables network support, and statically links these exact source releases:

- x264 stable `b35605ac`, GPL-2.0-or-later, 1,040,327-byte archive SHA-256
  `cd71a7515b0e9a012e1ac9b1f8415bebcaf6fc97d4db32286642ac4c0fbe24f9`;
- x265 4.2, GPL-2.0-or-later, 1,833,442-byte archive SHA-256
  `40b1ea0453e0309f0eba934e0ddf533f8f6295966679e8894e8f1c1c8d5e1210`;
- libvpx 1.16.0, BSD-3-Clause, 5,635,379-byte archive SHA-256
  `7a479a3c66b9f5d5542a4c6a1b7d3768a983b1e5c14c60a9396edc9b649e015c`;
- Opus 1.6, BSD-3-Clause, 36,317,446-byte archive SHA-256
  `b7637334527201fdfd6dd6a02e67aceffb0e5e60155bbd89175647a80301c92c`;
- zlib 1.3.1, Zlib, 1,512,791-byte archive SHA-256
  `9a93b2b7dfdac77ceba5a558a580e74667dd6fede4585b91eefb60f03b72df23`.

The archive URLs, exact revisions, extracted-tree digests, and selected license
identifiers are recorded in
[`native/framescaper-media-host/build/ffmpeg-9.0.1-external-sources.json`](native/framescaper-media-host/build/ffmpeg-9.0.1-external-sources.json)
and the shared native-source acquisition register. Each source archive contains
its complete upstream copyright and license text.

[`native/framescaper-media-host/source-manifest.json`](native/framescaper-media-host/source-manifest.json)
and the host-local notice pin the source and five build recipes.
[`config/framescaper-media-host-payload-manifest.json`](config/framescaper-media-host-payload-manifest.json)
is a payload-free `ci-generated` source template. The dedicated target-native
workflow builds and tests each target, records its exact hashes and complete
linked-source identities, and embeds this notice plus a corresponding-source
descriptor in the result that staging revalidates before changing that target
to `built`. This source record does not activate the development-only legacy
`@ffmpeg/core` 0.12.10 / FFmpeg 5.1.4 evidence above.

## OpenFX 1.5.1 source candidate

The Framescaper scanner/runtime-host build pins OpenFX tag
`OFX_Release_1.5.1`, requested commit prefix `ab77951` (full commit
`ab779510b2655b4d11a7e01e5c521f9aa8c88976`), under BSD-3-Clause. The pinned
commit archive is 9,837,777 bytes with SHA-256
`7f4fcde6c4bff3ee1f95a0b73a805e662a3e030999523165b40cfbe76c1ab9f5`.

[`native/framescaper-openfx-host/source-manifest.json`](native/framescaper-openfx-host/source-manifest.json)
and its host-local notice retain the tag, source digest, and five build recipes.
Framescaper does not redistribute user-installed OFX plug-ins, and
[`config/framescaper-openfx-host-payload-manifest.json`](config/framescaper-openfx-host-payload-manifest.json)
is a payload-free `ci-generated` source template. The dedicated target-native
workflow builds and tests each target, records its exact hashes and conformance
evidence, and produces a result that the staging command revalidates before
changing that target to `built`.

## Video-effect behavioral references

Soundscaper's clip video effects are independently authored AGPL-3.0-only
WebGL shaders and bounded FFmpeg filter plans. No MLT, GStreamer, frei0r,
OpenFX, or GStreamer plug-in source code or binaries are included.

The initial effect inventory and parameter behavior were researched against:

- MLT `v7.40.0`: <https://github.com/mltframework/mlt/tree/v7.40.0>;
  project license policy: <https://www.mltframework.org/docs/copyrightpolicy/>.
- GStreamer `1.28.5`: <https://gitlab.freedesktop.org/gstreamer/gstreamer/-/tree/1.28.5>;
  project licensing FAQ:
  <https://gstreamer.freedesktop.org/documentation/frequently-asked-questions/licensing.html>.
- FFmpeg filter behavior used as a documentation reference for independently
  authored plans, without shipping the development-only legacy
  `@ffmpeg/core` `0.12.10` above:
  <https://ffmpeg.org/ffmpeg-filters.html>.

MLT and GStreamer are catalog and behavior references only. Any future reuse
or close translation of their source, modules, shaders, metadata, or plug-ins
requires a new per-file copyright and license audit, retained notices, exact
source pinning, and an update to this document before distribution.

## Desktop runtime and build tooling

- Electron 45.2.3 — MIT; source: <https://github.com/electron/electron/tree/v45.2.3>. Packaged desktop applications include Electron's license and `LICENSES.chromium.html`, which carries Chromium and bundled component notices.
- `@modelcontextprotocol/core` 2.4.0 and `@modelcontextprotocol/server` 2.4.0 — the pinned desktop MCP protocol and server SDK packages. Their npm metadata declares Apache-2.0; the installed `LICENSE` files retain MIT for contributions without relicensing consent. Copyright the MCP project contributors; exact source packages: <https://registry.npmjs.org/@modelcontextprotocol/core/-/core-2.4.0.tgz> and <https://registry.npmjs.org/@modelcontextprotocol/server/-/server-2.4.0.tgz>.
- `@modelcontextprotocol/node` 2.1.2 — the desktop MCP Node HTTP adapter. Its npm metadata declares Apache-2.0; its installed `LICENSE` records the Apache-2.0 transition with MIT retained for contributions without relicensing consent. Copyright the MCP project contributors; exact source package: <https://registry.npmjs.org/@modelcontextprotocol/node/-/node-2.1.2.tgz>.
- `@hono/node-server` 2.1.6 — MIT; transitive HTTP adapter for the desktop MCP server; Copyright © 2022-present Yusuke Wada and Hono contributors; source and license: <https://github.com/honojs/node-server/tree/v2.1.6>.
- `hono` 4.13.17 — MIT; transitive HTTP routing for the desktop MCP server; Copyright © 2021-present Yusuke Wada and Hono contributors; source and license: <https://github.com/honojs/hono/tree/v4.13.17>.
- `zod` 4.6.7 — MIT; schema validation for desktop MCP tool inputs; Copyright © 2025 Colin McDonnell; source and license: <https://github.com/colinhacks/zod/tree/v4.6.7>.
- electron-builder 26.18.1 — MIT; build-time packaging tool, not part of the application runtime; exact npm source package: <https://registry.npmjs.org/electron-builder/-/electron-builder-26.18.1.tgz> (`sha512-uA3To9X/D4ozwP8k/o/MCfKi/xETyPV0FkhTaqdgIT679uexsQ8QFE+PhF8x6PY8W1jIJrw9/yadTuOWTpmAew==`); upstream repository: <https://github.com/electron-userland/electron-builder>.
- `@electron/fuses` 2.1.3 — MIT; build-time hardening tool used to disable unsafe Electron runtime switches during package finalization; source: <https://github.com/electron/fuses/tree/v2.1.3>.
- `@resvg/resvg-js` 2.6.2 — MPL-2.0; unmodified build-time rasterizer used only to derive platform icons from the existing Soundscaper SVG mark; source: <https://github.com/yisibl/resvg-js/tree/v2.6.2>.
- `wawoff2` 2.0.1 — MIT; pinned build-time WebAssembly compiler used only to derive the browser-delivery `MusescoreIcon.woff2` from the retained upstream TTF; source: <https://github.com/fontello/wawoff2/tree/2.0.1>.

Electron and its embedded Chromium/Node.js runtime are shipped only in desktop
artifacts. Build-only packaging and icon tools are not shipped. Soundscaper does
not modify these packages; their installed license files and upstream source are
available from the pinned links above.

## Node DSP test runtime

`node-web-audio-api` 2.2.0 — BSD-3-Clause; Copyright (c) 2021-present IRCAM –
Centre Pompidou (France, Paris). This unmodified development dependency supplies
Web Audio for Node DSP integration tests and is excluded from the browser and
packaged desktop runtime dependencies. Exact npm archive:
<https://registry.npmjs.org/node-web-audio-api/-/node-web-audio-api-2.2.0.tgz>
(`sha512-qM3dW3Z5HIz+O+++Uiia8x0OSNHcfJGUlexpCTdAkw8JlM17Ru1nV9a94wlxNRXqxT0Lr/ewwEnBXUwGMt24AA==`);
upstream source: <https://github.com/ircam-ismm/node-web-audio-api/tree/030018b81025d1797569b06d6295fadd32d2354e>;
license: <https://github.com/ircam-ismm/node-web-audio-api/blob/030018b81025d1797569b06d6295fadd32d2354e/LICENSE>.
Its native backend includes the MIT-licensed `web-audio-api` 1.7.0 Rust core
(<https://github.com/orottier/web-audio-api-rs/tree/v1.7.0>) and MPL-2.0-licensed
Symphonia 0.6.0 (<https://github.com/pdeljanov/Symphonia/tree/v0.6.0>).

## Node DOM test runtime

`jsdom` 31.0.0 supplies the DOM host for Node editor integration tests. It is an
unmodified development dependency, excluded from the browser and packaged
desktop runtime dependencies. Exact npm archive:
<https://registry.npmjs.org/jsdom/-/jsdom-31.0.0.tgz>
(`sha512-xAkhD9z1eyFC5+QUi9K24CaZJgdCQ2GOGLW1GdVDoQvkp/AxEH9TQ0pAplPOlIiV92hfcgnFOADZypbjgbBT6Q==`);
upstream source and complete license:
<https://github.com/jsdom/jsdom/tree/825fa8efc1e29ec19e4c17a59d28abfb4aa3dc8e> and
<https://github.com/jsdom/jsdom/blob/825fa8efc1e29ec19e4c17a59d28abfb4aa3dc8e/LICENSE.txt>.
Its MIT notice credits Elijah Insua and retains the notices for CSS and
generated grammar data from Guillaume Lebas, Roman Dvornov, W3C, and Mathias
Bynens. The same license file preserves the W3C Software and Document License
(2023) for CSS Color 4 algorithms and Unicode License V3 for Unicode character
data. The locked dependency closure additionally retains MIT, BSD-3-Clause
(`tough-cookie` 6.1.0), Apache-2.0 (`xml-name-validator` 5.0.0), and
BlueOak-1.0.0 (`lru-cache` 11.5.3) terms in its installed license files.
The optional native canvas peer is not installed for these tests.

`@types/jsdom` 30.0.0 supplies development-only TypeScript declarations under
MIT; Copyright (c) Microsoft Corporation. Exact npm archive:
<https://registry.npmjs.org/@types/jsdom/-/jsdom-30.0.0.tgz>
(`sha512-uAHGxujGE0cDaKGdK28zgDotFtNA7MKq5DXl8LrfdxdCI8VHcg15oJz+amHTChPNI5JpgEPQWc2xFdrw3em/nQ==`);
source: <https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/jsdom>.
Neither the DOM test host nor its declarations are included in normal product
bundles or in the browser-only `nightly-with-tests` tooling closure.

## Nightly-with-tests diagnostic tooling

The opt-in `nightly-with-tests` CI artifact is a diagnostic test runner, not a
normal desktop package or public release. It additionally distributes the
following pinned tools solely so the extracted application can run its bundled
browser workflows without an npm installation:

- `@playwright/test` 1.64.1, `playwright` 1.64.1, and `playwright-core` 1.64.1 — Apache-2.0; Copyright Microsoft Corporation; source: <https://github.com/microsoft/playwright/tree/v1.64.1>
- `@axe-core/playwright` 4.14.0 and `axe-core` 4.14.0 — MPL-2.0; Copyright Deque Systems, Inc.; source: <https://github.com/dequelabs/axe-core/tree/v4.14.0>
- WinLDD `PrintDeps.exe` (Playwright revision 1007) — MIT; Copyright (c) 2020 Julien Waechter; source and embedded license header: <https://github.com/microsoft/playwright/blob/v1.64.1/browser_patches/winldd/PrintDeps.cpp>; binary-only archive recipe: <https://github.com/microsoft/playwright/blob/v1.64.1/browser_patches/winldd/archive.sh>; bundled terms: [`LICENSES/Playwright-winldd-MIT.txt`](LICENSES/Playwright-winldd-MIT.txt)
- `esbuild` 0.28.2 — MIT; Copyright (c) 2020 Evan Wallace; source: <https://github.com/evanw/esbuild/tree/v0.28.2>; the browser specs compile the TypeScript sources they serve to each engine. Each package targets exactly one platform, so the artifact carries only the `@esbuild/<platform>-<architecture>` 0.28.2 binary package its own target runs, under the same MIT terms and the `esbuild` `LICENSE.md` staged beside it
- `typescript` 6.0.3 — Apache-2.0; Copyright Microsoft Corporation; source: <https://github.com/microsoft/TypeScript/tree/v6.0.3>

Playwright's pinned browser inventory for that artifact identifies
Chrome for Testing 156.0.8078.4 (Playwright revision 1248),
Firefox 157.0 (Playwright revision 1555), and
WebKit 27.2 (Playwright revision 2370). Platform-specific revision
overrides remain recorded in the distributed `playwright-core/browsers.json`.
The downloaded archives retain the license and notice material they provide,
including Chromium's component notices and Playwright's LGPL-2.1 FFmpeg copy;
the corresponding Playwright browser patches and build scripts are at
<https://github.com/microsoft/playwright/tree/v1.64.1/browser_patches>.

The artifact also retains each staged npm package's installed `LICENSE`,
`NOTICE`, and third-party-notice files. This deliberately broader diagnostic
distribution does not change the dependency surface of the normal Soundscaper
or Framescaper desktop executables.

## Motionscaper rasterization

- `canvaskit-wasm` 0.42.0 — BSD-3-Clause; Copyright 2011 Google Inc.; upstream: <https://github.com/google/skia>; full package license: `LICENSES/canvaskit-wasm.txt`. The exact registry archive, source revision, loader/WASM hashes, and bundled Inter fallback-font hashes are retained in `config/motionscaper-raster-runtime.json`. The regular Latin, Greek, Cyrillic and Vietnamese Inter subsets use the existing SIL Open Font License 1.1 font distribution recorded below. `node scripts/audit-motionscaper-raster-runtime.mjs` checks the pinned installed assets before bundling. CanvasKit is loaded only when motion rasterization is requested.
- `@webgpu/types` 0.1.21 — BSD-3-Clause; compile-time WebGPU definitions used by CanvasKit; upstream: <https://github.com/gpuweb/types>.
## AAF standard dictionary

The AAF exporter carries a standard dictionary seed generated with `pyaaf2 1.7.1`
(MIT; <https://github.com/markreidvfx/pyaaf2>).
`src/common/editor/aaf/standard-dictionary.json` retains its payload SHA-256.
`scripts/generate-aaf-template.py` reproduces it from the pinned reference wheel
in `config/interchange-conformance-tools.json`. The application uses its own
TypeScript reader and writer and needs no Python runtime.

The MIT License (MIT)

Copyright (c) 2017 Mark Reid

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Interchange conformance reference implementations

The opt-in interchange reference tests execute these pinned Python packages as
independent readers. The diagnostic nightly-with-tests artifact includes them
with their upstream notices; normal Soundscaper and Framescaper bundles exclude
them:

- `opentimelineio 0.18.1` — Apache-2.0; source: <https://github.com/AcademySoftwareFoundation/OpenTimelineIO/tree/v0.18.1>
- `otio-cmx3600-adapter 1.0.0` — Apache-2.0; source: <https://github.com/OpenTimelineIO/otio-cmx3600-adapter/tree/v1.0.0>
- `otio-fcpx-xml-adapter 1.0.0` — Apache-2.0; source: <https://github.com/OpenTimelineIO/otio-fcpx-xml-adapter/tree/v1.0.0>
- `xmlschema 3.4.5` — MIT; Copyright (c) 2016-2024 SISSA; source: <https://github.com/sissaschool/xmlschema/tree/v3.4.5>
- `pyaaf2 1.7.1` — MIT; Copyright (c) 2017 Mark Reid; source: <https://github.com/markreidvfx/pyaaf2>; license text above.
- `elementpath 4.8.0` — MIT; Copyright (c) 2018-2025 SISSA; source: <https://github.com/sissaschool/elementpath/tree/v4.8.0>

Exact package versions and wheel SHA-256 verification rules are recorded in
[`config/interchange-conformance-tools.json`](config/interchange-conformance-tools.json).

The diagnostic artifact also carries CPython 3.12.15 from the
[Python Build Standalone 20261013 release](https://github.com/astral-sh/python-build-standalone/releases/tag/20261013),
under the Python Software Foundation license and the dependency terms retained
in `vendor/interchange-conformance/python/licenses/` and the installation's
package notice files. Its source archives and SHA-256 digests are recorded in
[`config/nightly-interchange-python.json`](config/nightly-interchange-python.json).
The complete upstream `PYTHON.json` records the interpreter's bundled libraries
and license paths. Windows ARM64 uses its x64 interpreter under Windows
emulation because the pinned OpenTimelineIO has no Windows ARM64 wheel.

The DAWproject conformance test validates against the format's published XML
schemas, which are committed as test fixtures and are not part of any shipped
artifact: `tests/fixtures/dawproject/Project.xsd` and
`tests/fixtures/dawproject/MetaData.xsd` — MIT; Copyright (c) 2020 Bitwig;
DAWproject 1.0, from <https://github.com/bitwig/dawproject> at commit
`2c45c639e06e7a7e03b634e2a97bf867d94ca177`; license text retained in
`tests/fixtures/dawproject/LICENSE`. The DAWproject reader and writer in
`src/common/editor/dawproject-*.ts` are original implementations written from
that schema and include no code from the reference library.

## Packaged browser dependencies

The browser tools can distribute the following pinned browser-side packages as part of the site build:

- Audacity design system (vendored in-tree at `vendor/audacity-design-system/`) — `@audacity-ui/components` 0.10.3, `@audacity-ui/core` 0.1.0, `@audacity-ui/tokens` 0.1.0 — declared MIT in each package manifest (the upstream repository ships no LICENSE file); vendored from branch `master`, commit `f5a0e9ee9e9c1ea59a3a13adb516ef0cc3f89447`, which released 0.10.3 and moved the components package from the `@dilsonspickles` scope without pushing a `components-v0.10.3` tag; source: <https://github.com/DilsonsPickles/audacity-design-system/tree/f5a0e9ee9e9c1ea59a3a13adb516ef0cc3f89447/packages>; local modifications are recorded in `vendor/audacity-design-system/README.md` and the pinned upstream revision in `vendor/audacity-design-system/UPSTREAM` (verified by `check:notices`)
- Roseus colormap — MIT; Copyright © dofuuz; the 256-entry colormap table in `vendor/audacity-design-system/components/src/utils/roseus-colormap.ts`; source: <https://github.com/dofuuz/roseus>
- `@fontsource-variable/inter` 5.3.0 — SIL Open Font License 1.1; self-hosted variable Inter, Copyright 2016 The Inter Project Authors; upstream: <https://github.com/rsms/inter>; full license: `LICENSES/inter-variable.txt`
- `@fontsource-variable/jost` 5.3.0 — SIL Open Font License 1.1; self-hosted variable Jost for the site sidebar, Copyright 2020 The Jost Project Authors; upstream: <https://github.com/indestructible-type/Jost>; full license: `LICENSES/jost-variable.txt`
- `@fontsource/inter` 5.3.0 — SIL Open Font License 1.1; self-hosted WOFF/WOFF2 distribution of Inter, Copyright 2016 The Inter Project Authors; source metadata and font files: <https://github.com/fontsource/font-files/tree/main/fonts/google/inter>; upstream font source: <https://github.com/rsms/inter>; full license text is retained in the installed package's `LICENSE` file
- `@fontsource/nunito-sans` 5.3.0 — SIL Open Font License 1.1; self-hosted editor skin fonts, Copyright 2016 The Nunito Sans Project Authors; upstream: <https://github.com/Fonthausen/NunitoSans>; full license: `LICENSES/nunito-sans.txt`
- Test-only Noto Sans Arabic regular Arabic subset from `@fontsource/noto-sans-arabic` 5.2.10 and Noto Sans SC regular Simplified Chinese subset from `@fontsource/noto-sans-sc` 5.2.8 — SIL Open Font License 1.1; Copyright 2022 The Noto Project Authors / Google Inc. Upstreams: <https://github.com/notofonts/arabic>, <https://github.com/notofonts/noto-cjk>. Unmodified WOFF2 bytes, full package licenses, exact archive/file hashes and reproduction notes live in `tests/fixtures/motionscaper-fonts/`. These imported-font fixtures are excluded from application/runtime bundles.
- `@fontsource/jetbrains-mono` 5.3.0 — SIL Open Font License 1.1; self-hosted editor skin fonts, Copyright 2020 The JetBrains Mono Project Authors; upstream: <https://github.com/JetBrains/JetBrainsMono>; full license: `LICENSES/jetbrains-mono.txt`
- `@sqlite.org/sqlite-wasm` 3.54.1-build1 — official SQLite WebAssembly distribution; SQLite core is dedicated to the public domain; source and blessing: <https://sqlite.org/wasm/doc/trunk/index.md> and <https://sqlite.org/copyright.html>
- `@zip.js/zip.js` 2.24.0 — BSD-3-Clause; Copyright © 2023 Gildas Lormeau; source and license: <https://github.com/gildas-lormeau/zip.js/tree/v2.24.0>
- `@noble/hashes` 2.4.0 — MIT; Copyright © 2022 Paul Miller; source and license: <https://github.com/paulmillr/noble-hashes/tree/2.4.0>
- `fflate` 0.8.3 — MIT; source: <https://github.com/101arrowz/fflate>
- `midi-file` 1.2.4 — MIT; source and license: <https://github.com/carter-thaxton/midi-file/tree/f97a02956bdf09b2b72b9f900a82393973681f02>; exact npm archive: <https://registry.npmjs.org/midi-file/-/midi-file-1.2.4.tgz> (`sha512-B5SnBC6i2bwJIXTY9MElIydJwAmnKx+r5eJ1jknTLetzLflEl0GWveuBB6ACrQpecSRkOB6fhTx1PwXk2BVxnA==`). [Upstream MIT license](LICENSES/midi-file/LICENSE.md). The [local patch](patches/npm/midi-file+1.2.4.patch) preserves opaque meta events and enforces the editor's size and format limits.
- `gettext-parser` 10.0.0 — MIT; Copyright (c) 2014-2015 Andris Reinman; source: <https://github.com/smhg/gettext-parser>; development-only PO parsing for reviewed community translation imports, excluded from the browser application
- `@types/gettext-parser` 9.0.0 — MIT; Copyright (c) Microsoft Corporation; source: <https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/gettext-parser>; development-only TypeScript declarations for the PO importer
- `@echogarden/pffft-wasm` 0.4.2 — UCAR/NCAR permissive license; SIMD WebAssembly build of PFFFT used by spectrograms, spectral editing, and FFT-based effects; source: <https://github.com/echogarden-project/pffft-wasm>
- `mediabunny` 1.65.2 — MPL-2.0; pure-TypeScript browser media toolkit used for browser-native AAC and MP4/WebM container generation; exact npm archive: <https://registry.npmjs.org/mediabunny/-/mediabunny-1.65.2.tgz> (`sha512-goZpibvo/5hkc/56WVNm93Ini+o7K4y8aXA20c/BN1B+m3L5aHQa8MTvO+S1APg/YI8kMILtrX6QCqUtxLW7bA==`); upstream source: <https://github.com/Vanilagy/mediabunny>; Soundscaper adds opt-in half-millisecond WebM segment ticks for exact Opus pre-skip and a decoder-only AVC raster configuration (2026-11-19), modifies uncommon FLAC frame sample-rate kilohertz units, and bounded ordered MP4 localized-text data values (2026-10-24), and ID3 unsynchronisation byte removal, frame boundaries, optional payload-header decoding, legacy recording-date assembly, picture MIME fields and exact artwork descriptions, null-separated text lists, custom text-key custody, legacy user-defined text frames, UTC timestamp precision, empty UTF-16 field boundaries, genre references and refinements, and fallback fields, appended footer-tag discovery and repeated structured-frame custody, CRC-protected MPEG information-frame recognition and exclusion of terminal APE binary previews from MPEG packet traversal, plus MP4 multi-value cover-art, numeric-genre, reverse-DNS custom-tag reading, bounded localized QuickTime international-text records, modern metadata precedence over compatibility user data, order-independent MP4 metadata key tables, and own-key MP4/Matroska custom-tag custody, plus Matroska all-track tag targets, order-independent tag fields and track settings, nested-tag subject ownership, original-language tag selection, collision-safe Matroska attachment/tag namespaces with FileUID-preserving remux, repeated Matroska text records and repeated Xiph comment records (2026-10-23), with the MPL-preserving source and distribution changes in [`patches/npm/mediabunny+1.65.2.patch`](patches/npm/mediabunny+1.65.2.patch)
- `@types/dom-mediacapture-transform` 0.1.12 — MIT; transitive compile-time definitions required by Mediabunny, represented in the npm production closure but not emitted as runtime JavaScript; exact npm archive: <https://registry.npmjs.org/@types/dom-mediacapture-transform/-/dom-mediacapture-transform-0.1.12.tgz> (`sha512-d7/QsLRwF864A5mgIM/YrfiglHoYn7zgCcAoJgW404r+2DwnNr7EBbLnCWpmOMgH8y0te73L1AV6H1bmauaWFw==`); source: <https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/dom-mediacapture-transform>
- `@types/dom-webcodecs` 0.1.13 — MIT; transitive compile-time WebCodecs definitions required by Mediabunny, represented in the npm production closure but not emitted as runtime JavaScript; exact npm archive: <https://registry.npmjs.org/@types/dom-webcodecs/-/dom-webcodecs-0.1.13.tgz> (`sha512-O5hkiFIcjjszPIYyUSyvScyvrBoV3NOEEZx/pMlsu44TKzWNkLVBBxnxJz42in5n3QIolYOcBYFCPZZ0h8SkwQ==`); source: <https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/dom-webcodecs>
- `react` 19.2.9 — MIT; Copyright © Meta Platforms, Inc. and affiliates; source and license: <https://github.com/facebook/react/tree/v19.2.9/packages/react>
- `react-dom` 19.2.9 — MIT; Copyright © Meta Platforms, Inc. and affiliates; source and license: <https://github.com/facebook/react/tree/v19.2.9/packages/react-dom>
- `scheduler` 0.27.0 — MIT; transitive React scheduler runtime; Copyright © Meta Platforms, Inc. and affiliates; source and license: <https://github.com/facebook/react/tree/v19.2.9/packages/scheduler>
- `sql.js` 1.16.0 — MIT; source: <https://github.com/sql-js/sql.js> (retained for unrelated legacy tools; AUP4 uses the official SQLite WASM package)

## Handbook comparison assets

- `@fontsource-variable/roboto-condensed` 5.3.0 — SIL Open Font License 1.1. Copyright 2011 Google Inc. [Upstream font source](https://github.com/google/fonts/tree/main/ofl/robotocondensed) and [full license](handbook/public/licenses/roboto-condensed.txt).
- Audacity — the [Audacity 4.0.2 application icon](https://github.com/audacity/audacity/blob/7472497768314bcd4c641ef6dc91e366d92b2fcc/share/icons/AppIcon/AU4_AppIcon_64x64.png), with [GPLv3 terms](LICENSES/GPL-3.0.txt).
- Audition — Adobe's [2026 product icon](https://www.adobe.com/cc-shared/assets/img/product-icons/svg/audition.svg), sourced from the [Wikimedia Commons copy](https://commons.wikimedia.org/wiki/File:Adobe_Audition_CC_2026_icon.svg).
- Ardour — Thorsten Wilms's SVG from the [Ardour source tree](https://github.com/Ardour/ardour/blob/b38ef9be00ffaaf297ea3cb72b84bbfb39d8904c/tools/misc_resources/ardour_logo_reloaded.svg), with its [upstream GPL terms](handbook/public/licenses/ardour.txt).
- SoundCraft — [editing app icon](https://github.com/storytold/soundcraft/blob/8e700934fd37f74377b21d8625329ac517012e54/assets/app-icon/icon.svg) from v0.21.0. Copyright 2026 ArtCraft Team and the SoundCraft contributors, distributed under the [MIT license](handbook/public/licenses/soundcraft.txt).
- REAPER and FL Studio — the [Cockos](https://www.reaper.fm/favicon.ico) and [Image-Line](https://www.image-line.com/favicon.ico) product icons, converted to PNG.
- Hindenburg — the [Hindenburg Systems favicon](https://hindenburg.com/Favicons/hindy-favicon-64x64.png).
- Pro Tools — a reduced-size copy of the [Avid product badge](https://kb.avid.com/pkb/articles/Knowledge/How-to-Acquire-Pro-Tools).
- Ableton Live — a reduced-size copy of the Ableton website's [brand icon](https://cdn-resources.ableton.com/80bA26cPQ1hEJDFjpUKntxfqdmG3ZykO/static/images/apple-touch-icon.fb3597184cb0.png).
- Bitwig Studio and Logic Pro — reduced-size product marks from the [Bitwig press room](https://www.bitwig.com/press-room/) (`Bitwig_Studio_Logo_RGB.png`) and [Apple Support](https://support.apple.com/en-us/127131) (one-time purchase app icon).
- Cubase — the red symbol from [Steinberg's Cubase wordmark asset](https://ocl-steinberg-live.steinberg.net/_storage/asset/66148/storage/master/Cubase-generic-500px-color.svg).
- BandLab and Soundtrap — the [BandLab Studio favicon](https://www.bandlab.com/web-app/images/favicons/favicon-48x48-53ec365b4b.png) and the [Soundtrap favicon](https://static.soundtrap.com/public/favicon/favicon.svg).

Product marks identify the editors in the handbook comparison. They belong to
their respective owners.

## PipeWire public headers

The native helper addon reaches PipeWire through `dlopen` and never links or
redistributes the library. Its public headers are vendored under
`vendor/pipewire-headers/` because the SPA format builders the addon needs are
static inline functions in the headers rather than exported symbols, so runtime
symbol resolution alone cannot reach them.

- `pipewire` 1.0.5 — MIT; source:
  <https://gitlab.freedesktop.org/pipewire/pipewire/-/archive/1.0.5/pipewire-1.0.5.tar.gz>
  (`c5a5de26d684a1a84060ad7b6131654fb2835e03fccad85059be92f8e3ffe993`).
  Vendored scope is the two public include trees, unmodified, plus the
  meson-generated `pipewire/version.h` pinned to the same tag. The upstream
  licence text is retained at `vendor/pipewire-headers/COPYING`.

## Optional local assistance runtime

The optional on-device assistance features load their speech runtime from
`sherpa-onnx-node`, declared as an optional dependency so the editor installs,
builds, and runs without it. Desktop preparation builds the authenticated
2.0.1 Node-API closure against the pinned GPU-capable ONNX Runtime on macOS
ARM64, Linux x64/ARM64, and Windows x64/ARM64. Every target retains its GPU
providers and CPU fallback. The npm platform packages are installation seeds;
their native binaries do not replace the authenticated source build.

- `sherpa-onnx-node` 2.0.1 — Apache-2.0; Next-gen Kaldi speech runtime;
  source and license: <https://github.com/k2-fsa/sherpa-onnx>
- `sherpa-onnx-darwin-arm64` 2.0.1 — Apache-2.0; Next-gen Kaldi speech runtime;
  source and license: <https://github.com/k2-fsa/sherpa-onnx>
- `sherpa-onnx-darwin-x64` 2.0.1 — Apache-2.0; Next-gen Kaldi speech runtime;
  source and license: <https://github.com/k2-fsa/sherpa-onnx>
- `sherpa-onnx-linux-arm64` 2.0.1 — Apache-2.0; Next-gen Kaldi speech runtime;
  source and license: <https://github.com/k2-fsa/sherpa-onnx>
- `sherpa-onnx-linux-x64` 2.0.1 — Apache-2.0; Next-gen Kaldi speech runtime;
  source and license: <https://github.com/k2-fsa/sherpa-onnx>
- `sherpa-onnx-win-arm64` 2.0.1 — Apache-2.0; Next-gen Kaldi speech runtime;
  source and license: <https://github.com/k2-fsa/sherpa-onnx>
- `sherpa-onnx-win-ia32` 2.0.1 — Apache-2.0; Next-gen Kaldi speech runtime;
  source and license: <https://github.com/k2-fsa/sherpa-onnx>
- `sherpa-onnx-win-x64` 2.0.1 — Apache-2.0; Next-gen Kaldi speech runtime;
  source and license: <https://github.com/k2-fsa/sherpa-onnx>

Version 2 removes bundled espeak-ng and piper-phonemize. Soundscaper's Sherpa
build keeps TTS disabled; Kokoro uses its separately authenticated runtime.
The GPU closure also includes utf8proc 2.12.0 under MIT, with its Unicode
Data Files and Software License notices retained in `SHERPA_NOTICES.txt`.

Desktop packages also redistribute these CPU runtimes. Their exact upstream
sources, license files, and target payloads are authenticated during packaging;
the generated inventories ship inside the application archive:

- `onnxruntime-node` 1.29.0 — MIT; source and license:
  <https://github.com/microsoft/onnxruntime/tree/v1.29.0>
- whisper.cpp v1.9.3 — MIT; source and license:
  <https://github.com/ggml-org/whisper.cpp/tree/v1.9.3>
- llama.cpp b10509 — MIT; source and license:
  <https://github.com/ggml-org/llama.cpp/tree/fe8156f789011f6ea0baf6917ea09f88b89d9554>

ONNX Runtime is extracted from its pinned npm archives without running the
optional accelerator installer. The runtime includes the upstream MIT license
and third-party notices. whisper.cpp is built from its pinned source revision,
with a recorded inherited-stdout compatibility patch, and includes its MIT
license, the compiled miniaudio/stb_vorbis and YaRN notices, and build provenance.
Linux builds also include copyright, license, and runtime exception notices for
the statically linked GNU libgcc and libstdc++ libraries. These notices accompany
the CLI and are included in its authenticated file inventory.
The independent public-supply candidate register
does not describe these application-local builds.

llama.cpp is built as the static CPU `llama-completion` helper from its exact
36,871,166-byte source archive (SHA-256
`e26beb2d3e45ea6fc3d611fa98b69159e1c3ca15473197375bd2af8b1cd281c1`).
Two source compatibility changes honor disabled thinking and remove a human
status trailer from JSON output; the build receipt records their input, output,
and patch hashes. The package preserves llama.cpp's MIT license, nlohmann JSON,
cpp-httplib, and YaRN MIT notices. Linux packages include GCC copyright and
runtime exception notices for static libgcc/libstdc++. Server and multimodal
targets are not built. The authenticated generated package inventory binds
every executable and notice file to its exact bytes.

The Milestone 7 supply-candidate register pins upstream identities for
wav2vec2-base-960h, TIGER-DnR, PANNs Cnn10 and its AudioSet map, Beat This
small0/final0, TransNetV2, and Qwen3-4B Q4_K_M. Those pins are conversion and
review inputs, not a redistribution notice. TIGER, PANNs, Beat This, and
TransNetV2 now have a repository-owned CPython 3.12 conversion/parity runner.
Its direct environment (`einops`, `huggingface-hub`, `librosa`, `numpy`,
`onnx`, `onnx2torch`, `onnxruntime`, `protobuf`,
`rotary-embedding-torch`, `safetensors`,
`scipy`, `soundfile`, `soxr`, `tensorflow-cpu`, `tf2onnx`, `torch`,
`torchaudio`, `torchlibrosa`, and `torchvision`) and transitive artifacts are
version- and hash-locked in the conversion tool's `pyproject.toml` and
`uv.lock`. These are external conversion-lab tools, not dependencies or bytes
distributed in the Soundscaper/Framescaper application, runtime packs, model
packs, Pages bundle, or ASAR. A retained external run must archive the exact
environment's applicable licenses and notices before its evidence can be
admitted. Actual conversion identities, source-framework parity results, command
logs, and raw comparison outputs are retained in
`evidence/milestone-7-model-conversion/`. The additional models still need their
reviewed digest-pinned production catalog entries before Model Manager can offer them.

Model weights are separately downloaded, never bundled, and each is recorded in
`config/production-licensing-matrix.json`. Published catalog models and additional
published artifacts are distinguished below. An artifact notice or successful
public download does not substitute for the catalog entry required to
install and execute a model.

### Mirrored assistance models

- GTCRN 1.0.0 — MIT; Copyright (c) 2024 Rong Xiaobin. The official streaming
  ONNX checkpoint is mirrored without modification. Source, weights, and license:
  <https://github.com/Xiaobin-Rong/gtcrn/tree/502ebfab64da7c4a9af78dcb9c6ceef1ebb01c73>.
- DPDFNet2 48 kHz 1.0.0 — Apache-2.0; Ceva-IP and contributors. The
  `dpdfnet2_48khz_hr.onnx` artifact is identity-mirrored from Sherpa's reviewed
  speech-enhancement release. Source and license:
  <https://github.com/ceva-ip/DPDFNet/tree/9bd9844a227bb6aa57e55588d8d0e961fcff1c46>;
  model publisher: <https://huggingface.co/Ceva-IP/DPDFNet>.
- VoxLock 1.1.1 — Apache-2.0; Arbaz Siddiqui and contributors. The enrollment
  and int8 chunk graphs retain upstream's Sherpa metadata and are mirrored
  without changes. Model card and weight revision:
  <https://huggingface.co/arbazsiddiqui/voxlock/tree/a50f4e1d109301d4b6f61dec57ebb1a61e7d8f03>;
  model release: <https://github.com/arbazsiddiqui/voxlock/releases/tag/sherpa-onnx-models>.
  The card names LibriSpeech and AMI and the Wespeaker VoxCeleb ECAPA-TDNN512
  base model; a complete independent training-data audit is not claimed.

The exact mirrored enhancement artifacts are:

- `gtcrn/1.0.0/gtcrn_simple.onnx`: 535638 bytes; SHA-256 `e77603ac0c23dac3227dd2d7135b3a585cbee2679048aecfa886657d3ae1b534`.
- `dpdfnet2-48khz/1.0.0/dpdfnet2_48khz_hr.onnx`: 10596848 bytes; SHA-256 `0b399f8a58dc4d70d8cd97541f5c39869406145193b957d00a03b66070944928`.
- `voxlock/1.1.1/voxlock_enroll.onnx`: 12476014 bytes; SHA-256 `5d06048c156bb8cd422d29848e6d38fb26a7b39f6f7fd92eccf2a6ed1ce003c6`.
- `voxlock/1.1.1/voxlock_chunk_int8.onnx`: 66608910 bytes; SHA-256 `df61a9d0062b0adbcf1182302b1eb8b815f15ac47ea4923e8e164c1aff64121d`.

GTCRN's MIT license:

```text
MIT License

Copyright (c) 2024 Rong Xiaobin

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

DPDFNet and VoxLock use the Apache-2.0 license reproduced below:

```text
Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS

   APPENDIX: How to apply the Apache License to your work.

      To apply the Apache License to your work, attach the following
      boilerplate notice, with the fields enclosed by brackets "[]"
      replaced with your own identifying information. (Don't include
      the brackets!)  The text should be enclosed in the appropriate
      comment syntax for the file format. We also recommend that a
      file or class name and description of purpose be included on the
      same "printed page" as the copyright notice for easier
      identification within third-party archives.

   Copyright [yyyy] [name of copyright owner]

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.
```

Each model below has exact artifact digests. Public HEAD, byte-range, CORS, and
full SHA-256 readback records for the additional artifacts are retained in
`evidence/local-model-publication/`; those records cover only their named files.
This heading is retained as the catalog's stable offline notice anchor.

- Silero VAD 6.2.1 — MIT; Copyright © Silero Team; voice activity detection;
  source and license: <https://github.com/snakers4/silero-vad/tree/7e30209a3e901f9842f81b225f3e93d8199902b1>.
  Not to be confused with the `silero-models` repository, which is a separate project under different terms and is not a source here.
  Mirrored artifacts:
  - `silero_vad.onnx`, 2,327,524 bytes, SHA-256
    `1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3`

- NVIDIA Parakeet TDT 0.6b v2 — CC-BY-4.0 (weights), Apache-2.0 (NeMo code); Copyright © NVIDIA Corporation; English speech recognition with word timestamps;
  source and license: <https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2>.
  Attribution to NVIDIA is required by CC-BY-4.0. ONNX export mirrored from <https://huggingface.co/istupakov/parakeet-tdt-0.6b-v2-onnx>.
  Mirrored artifacts:
  - `encoder.int8.onnx`, 652,184,296 bytes, SHA-256
    `a32b12d17bbbc309d0686fbbcc2987b5e9b8333a7da83fa6b089f0a2acd651ab`
  - `decoder.int8.onnx`, 7,257,753 bytes, SHA-256
    `b6bb64963457237b900e496ee9994b59294526439fbcc1fecf705b31a15c6b4e`
  - `joiner.int8.onnx`, 1,739,080 bytes, SHA-256
    `7946164367946e7f9f29a122407c3252b680dbae9a51343eb2488d057c3c43d2`
  - `tokens.txt`, 9,384 bytes, SHA-256
    `ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d`

- NVIDIA Parakeet TDT 0.6b v3 — CC-BY-4.0 (weights), Apache-2.0 (NeMo code); Copyright © NVIDIA Corporation; speech recognition across 25 European languages;
  source and license: <https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3>.
  Attribution to NVIDIA is required by CC-BY-4.0. ONNX export mirrored from <https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx>.
  Mirrored artifacts:
  - `encoder.int8.onnx`, 652,184,281 bytes, SHA-256
    `acfc2b4456377e15d04f0243af540b7fe7c992f8d898d751cf134c3a55fd2247`
  - `decoder.int8.onnx`, 11,845,275 bytes, SHA-256
    `179e50c43d1a9de79c8a24149a2f9bac6eb5981823f2a2ed88d655b24248db4e`
  - `joiner.int8.onnx`, 6,355,277 bytes, SHA-256
    `3164c13fc2821009440d20fcb5fdc78bff28b4db2f8d0f0b329101719c0948b3`
  - `tokens.txt`, 93,939 bytes, SHA-256
    `d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d`

- OpenAI Whisper large-v3-turbo (GGML q5_0) — MIT; Copyright © OpenAI; multilingual speech recognition;
  source and license: <https://huggingface.co/openai/whisper-large-v3-turbo>.
  GGML conversion mirrored from <https://huggingface.co/ggerganov/whisper.cpp> (MIT).
  Mirrored artifacts:
  - `ggml-large-v3-turbo-q5_0.bin`, 574,041,195 bytes, SHA-256
    `394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2`

- pyannote segmentation 3.0 — MIT; Copyright © Hervé Bredin and contributors; speaker segmentation for diarization;
  source and license: <https://huggingface.co/pyannote/segmentation-3.0>.
  The upstream repository is access-gated, so the artifact is mirrored from the redistributed ONNX conversion at <https://huggingface.co/csukuangfj/sherpa-onnx-pyannote-segmentation-3-0>; its LICENSE file is mirrored beside the weights.
  Mirrored artifacts:
  - `model.onnx`, 5,992,913 bytes, SHA-256
    `220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079`
  - `LICENSE`, 1,061 bytes, SHA-256
    `14d7016ad68e7394d6e6b78d96cc2ae431c905287b89674cfdf021e79e62b8ba`

- 3D-Speaker ERes2Net (VoxCeleb, 16 kHz) — Apache-2.0; Copyright © Alibaba Group; speaker embeddings for diarization clustering;
  source and license: <https://github.com/modelscope/3D-Speaker>.
  ONNX export mirrored from <https://huggingface.co/csukuangfj/speaker-embedding-models>.
  Mirrored artifacts:
  - `3dspeaker_speech_eres2net_sv_en_voxceleb_16k.onnx`, 26,485,263 bytes, SHA-256
    `c59158379255ad66e161679cca6af8d52d51e389e3224ab7d7a7baae295c2db5`

- DeepFilterNet3 — MIT OR Apache-2.0; Copyright © Hendrik Schröter and contributors; full-band speech denoise;
  source and license: <https://github.com/Rikorose/DeepFilterNet>.
  ONNX export mirrored from <https://huggingface.co/soniqo/DeepFilterNet3-ONNX>.
  Mirrored artifacts:
  - `deepfilter.onnx`, 8,608,859 bytes, SHA-256
    `e1157049059434ae0d5857e32c812abea227b975e946b2eb64d001abbce156d3`
  - `deepfilter-auxiliary.bin`, 126,976 bytes, SHA-256
    `47e84480f823ab95bee69d9f8a2344074e3d8e7dbb4370d44785b91698a4dca1`
  - `config.json`, 370 bytes, SHA-256
    `0f1cbfa0a0a5b9770e905cbcacb7a03340daaf1498d34435a51916ef58439bb6`

- YuNet (2026may) — MIT; Copyright © Shiqi Yu; face detection for reframe proposals;
  source and license: <https://github.com/opencv/opencv_zoo/tree/47534e27c9851bb1128ccc0102f1145e27f23f98/models/face_detection_yunet>.
  The model directory carries its own MIT license, which governs these weights; the repository-wide Apache-2.0 covers the zoo's harness code.
  Used for detection only: no face recognition, identification, or clustering is built on it.
  Mirrored artifacts:
  - `face_detection_yunet_2026may.onnx`, 229,738 bytes, SHA-256
    `ebafce4e3c118d6554634be5c27ab333b4c047a9a8c3faf1d7cf93101c22f0f0`

- D-FINE-N (COCO) — Apache-2.0; Copyright © Yansong Peng and contributors; person and object detection;
  source and license: <https://github.com/Peterande/D-FINE>.
  Checkpoint conversion at <https://huggingface.co/ustc-community/dfine-nano-coco>; ONNX export mirrored from <https://huggingface.co/onnx-community/dfine_n_coco-ONNX>, which declares that conversion as its base model.
  Mirrored artifacts:
  - `model.onnx`, 15,258,358 bytes, SHA-256
    `0f684f409618ee8a822410e754a29caa817d1aa16283ce89cad936d0a48e2f35`
  - `config.json`, 6,597 bytes, SHA-256
    `a5c7533f3b72be6bb102b93e1b34ca3643af4e0590408a7881543cbb0aa80c4c`
  - `preprocessor_config.json`, 444 bytes, SHA-256
    `cd38cd59999e7a95d68e487fbe5132df3d4e5c32a0836add57e6126ba0c4eaf1`

- U²-Net-P — Apache-2.0; Copyright © Xuebin Qin and contributors; saliency fallback for reframe proposals;
  source and license: <https://github.com/xuebinqin/U-2-Net>.
  ONNX conversion redistributed by <https://github.com/danielgatis/rembg> (MIT), which credits the upstream work and adds no terms of its own to the weights.
  Mirrored artifacts:
  - `u2netp.onnx`, 4,574,861 bytes, SHA-256
    `309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8`

- PP-OCRv4 mobile — Apache-2.0; Copyright © PaddlePaddle Authors; on-screen text recognition;
  source and license: <https://github.com/PaddlePaddle/PaddleOCR>.
  ONNX conversions mirrored from <https://huggingface.co/SWHL/RapidOCR>; the character dictionary is taken from PaddleOCR at commit `2661c7c0ef5c613e8f93c6e93b2e052399f0f854`.
  Mirrored artifacts:
  - `text_detection.onnx`, 4,745,517 bytes, SHA-256
    `d2a7720d45a54257208b1e13e36a8479894cb74155a5efe29462512d42f49da9`
  - `text_recognition.onnx`, 10,857,958 bytes, SHA-256
    `48fc40f24f6d2a207a2b1091d3437eb3cc3eb6b676dc3ef9c37384005483683b`
  - `text_orientation.onnx`, 585,532 bytes, SHA-256
    `e47acedf663230f8863ff1ab0e64dd2d82b838fceb5957146dab185a89d6215c`
  - `character_dictionary.txt`, 26,250 bytes, SHA-256
    `a1c84d9bdb9ab29043c58896224d32941783eb821629618416dcb08f12886492`

- nomic-embed-text-v1.5 — Apache-2.0; Copyright © Nomic AI; transcript embeddings for semantic search;
  source and license: <https://huggingface.co/nomic-ai/nomic-embed-text-v1.5>.
  The ONNX export is published by the licence holder alongside the original weights.
  Mirrored artifacts:
  - `model_quantized.onnx`, 137,296,292 bytes, SHA-256
    `b4342336debaea79de872370664b0aaeb67dea4605513d00ee236ea871a81f27`
  - `tokenizer.json`, 711,396 bytes, SHA-256
    `d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66`
  - `tokenizer_config.json`, 1,191 bytes, SHA-256
    `d7e0000bcc80134debd2222220427e6bf5fa20a669f40a0d0d1409cc18e0a9bc`
  - `special_tokens_map.json`, 695 bytes, SHA-256
    `5d5b662e421ea9fac075174bb0688ee0d9431699900b90662acd44b2a350503a`
  - `config.json`, 2,538 bytes, SHA-256
    `9ab00bd92cee80a569f708140b7b6c1661a65891ff3765b1519e181ba2f2c92b`

- SigLIP 2 base patch16-224 — Apache-2.0; Copyright © Google LLC; frame semantics and visual search;
  source and license: <https://huggingface.co/google/siglip2-base-patch16-224>.
  ONNX export mirrored from <https://huggingface.co/onnx-community/siglip2-base-patch16-224-ONNX>, which declares the upstream repository as its base model.
  Mirrored artifacts:
  - `vision_model_int8.onnx`, 94,553,333 bytes, SHA-256
    `0dd31785a2713f1113ef2272472165c69d580473dae38d7b47568ac587795e70`
  - `text_model_int8.onnx`, 283,438,275 bytes, SHA-256
    `3a0603d3a00c05a80a6ded4743c16aaac7b1e62cdcc7e362e7ce418659b96400`
  - `tokenizer.json`, 34,363,039 bytes, SHA-256
    `cb9140fae3ac5122c972d37adf83e1248471a38147ad76f8215c8872c6fd8322`
  - `config.json`, 435 bytes, SHA-256
    `e43a9f7692d3819886a82cb2097048258d444f123c67d37ec825f9345b019cf2`
  - `preprocessor_config.json`, 394 bytes, SHA-256
    `9b36b57ebaf20f09bf4c22100ccc21877ea6bfe5aead0c00c59f8af8ccefacfc`

#### Additional published model artifacts awaiting catalog publication

These eight artifacts have verified public readbacks. Installation still requires
the reviewed catalog entry. Full retained license texts are in
[`LICENSES/local-models/`](LICENSES/local-models/README.md).

- wav2vec2-base-960h — Apache-2.0; Facebook/Meta wav2vec2 authors;
  English word alignment. Source and model license:
  <https://huggingface.co/facebook/wav2vec2-base-960h/tree/6d2b9ffaac8aabc45934584ee608c5fb5ee34a4e>.
  The upstream ONNX bytes are unchanged; the distributed filename is `model.onnx`.
  Version 1.0.0: `model.onnx`, 377,887,594 bytes, SHA-256
  `b73fe60ddcd3fd07f91d65d50b4f10ba99039104c4fb5db5bdafbb27610bb6eb`.

- TIGER-DnR — MIT code, Apache-2.0 weights; code Copyright © 2026 Kai Li;
  dialogue/music/effects separation. Code:
  <https://github.com/JusperLee/TIGER/tree/9f18d4a10a7137e1ce8052cfb62215179f1287b6>;
  weights: <https://huggingface.co/JusperLee/TIGER-DnR/tree/b7a59560bbca10febbcd46fb01600f868e587f57>.
  The repository conversion extracts an ONNX neural core; the application owns
  spectrum preparation and waveform reconstruction. The weights are not retrained.
  Version 1.0.0: `network.onnx`, 29,623,224 bytes, SHA-256
  `df29b0e41e461eae1b43542ea374886ac0228af9e35eeed9914121d544d619ef`.

- PANNs Cnn10 — MIT; Copyright © 2018–2020 Qiuqiang Kong; AudioSet tagging.
  Source and license: <https://github.com/qiuqiangkong/audioset_tagging_cnn/tree/d2f4b8c18eab44737fcc0de1248ae21eb43f6aa4>;
  checkpoint: <https://zenodo.org/records/3987831>.
  Upstream publishes the checkpoint through the MIT source repository without
  separate checkpoint terms; that limitation is retained in the licensing matrix.
  The conversion exports the original network and its audio frontend to ONNX.
  Version 1.0.0: `panns-cnn10.onnx`, 25,217,285 bytes, SHA-256
  `b6aec410d3be2764228e910fabd7f853dd7309d2454f595a6c3f7422b4c56e24`.

- Beat This small0 and final0 — MIT; Copyright © 2024 Institute of Computational
  Perception, JKU Linz, Austria; beat and downbeat tracking. Source and license:
  <https://github.com/CPJKU/beat_this/tree/ad7974846029835307ba19a3d5cefbf40b243041>.
  Both v1.1.0 checkpoints are converted to ONNX with batch size one and variable
  frame counts. Upstream's training-data limitations remain recorded in the matrix.
  Version 1.1.0 artifacts:
  - `beat-this-small0.onnx`, 10,569,824 bytes, SHA-256
    `8e649b7f764873863ddef0115cf121308ef461b70e7a015a3461edf6f8552471`.
  - `beat-this-final0.onnx`, 83,176,882 bytes, SHA-256
    `62e8445705e1ea0cdf20bf15e02a58f40aa1f1c3d1369291ebc72739425d0128`.

- TransNetV2 — MIT; Copyright © 2020 Tomáš Souček; accurate shot detection.
  Source and license: <https://github.com/soCzech/TransNetV2/tree/85cef72af9a916bdfd7cc94a670c9cdfbf12d1ed>.
  The original TensorFlow checkpoint is converted through the upstream PyTorch
  converter to ONNX; retained comparisons cover all three frameworks.
  Version 1.0.0: `network.onnx`, 31,255,509 bytes, SHA-256
  `dd3b4314ac16bb23e7432d934a8695cf8d0f8a2720b5b639ed1a915480736fe2`.

- Qwen3-4B Q4_K_M — Apache-2.0; Qwen Team, Alibaba Cloud; local editorial text.
  Source and license: <https://huggingface.co/Qwen/Qwen3-4B-GGUF/tree/bc640142c66e1fdd12af0bd68f40445458f3869b>.
  Upstream GGUF bytes are unchanged; the distributed filename is `model.gguf`.
  Version 1.0.0: `model.gguf`, 2,497,280,256 bytes, SHA-256
  `7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5`.

#### Kokoro v1.0 speech synthesis model

- Kokoro-82M v1.0 — Apache-2.0 model weights; original model by hexgrad and
  ONNX export by ONNX Community. The exact fp32 ONNX graph, tokenizer, and 54
  unchanged voice-style files come from [ONNX Community revision
  `1939ad2a8e416c0acfeecc08a694d14ef25f2231`](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/tree/1939ad2a8e416c0acfeecc08a694d14ef25f2231).
  The [originating model card at
  `f3ff3571791e39611d31c381e3a41a3af07b4987`](https://huggingface.co/hexgrad/Kokoro-82M/blob/f3ff3571791e39611d31c381e3a41a3af07b4987/README.md)
  and the [ONNX model card](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/blob/1939ad2a8e416c0acfeecc08a694d14ef25f2231/README.md)
  are retained without edits in [`LICENSES/local-models/`](LICENSES/local-models/README.md).
  The full Apache-2.0 text is retained there as well. The original card states
  that the model used a few hundred hours of permissive or non-copyrighted
  audio, including public-domain, permissively licensed, and some synthetic
  audio. It does not provide a complete training dataset inventory.

- Attribution from the originating model card: [Koniwa `tnc`](https://github.com/koniwa/koniwa)
  audio (under one hour) is identified as [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/deed.ja),
  and [SIWIS](https://datashare.ed.ac.uk/handle/10283/2353) audio (under eleven
  hours) is identified as [CC BY 4.0](https://datashare.ed.ac.uk/bitstream/handle/10283/2353/license_text).
  Those attributions describe training inputs; the model files themselves are
  declared Apache-2.0. Soundscaper is not affiliated with or endorsed by any of
  the named upstream authors or data providers.

- The desktop offline grapheme-to-phoneme helper is built separately for each
  package target from the locked Python closure in
  [`scripts/kokoro-g2p/uv.lock`](scripts/kokoro-g2p/uv.lock) and the
  [frozen build recipe](scripts/kokoro-g2p/build.mjs). Kokoro and Misaki
  0.9.4 are Apache-2.0. The closure also includes phonemizer-fork 3.3.2 and
  eSpeak NG under GPL-3.0, num2words 0.5.14 under LGPL terms, and other
  dependencies under their recorded terms. Each desktop package carries its
  target-specific `python-license-inventory.json`, installed-wheel notices in
  `licenses/python/`, pinned upstream notices in `licenses/upstream/`, and
  `build-provenance.json` beside the frozen executable. The package's
  `assistance-kokoro-g2p-runtime-manifest.json` authenticates every helper,
  dependency, data, and notice file before use. The [notice source
  register](scripts/kokoro-g2p/notices/sources.json) pins upstream texts needed
  when a wheel omitted them; the lock and build recipe record the corresponding
  source and version inputs. The ONNX model files listed below remain separate
  downloads.

The published version 1.0.0 model files are listed below. Each digest identifies
an upstream source file and the matching product mirror byte. Public HEAD,
byte-range, CORS, and full SHA-256 readback are retained in
[`evidence/local-model-publication/kokoro-82m-v1.0.json`](evidence/local-model-publication/kokoro-82m-v1.0.json).
The source paths and pinned URLs are in
[`config/assistance-kokoro-model-source-candidate.json`](config/assistance-kokoro-model-source-candidate.json).

- `af_alloy.bin` — 522,240 bytes; SHA-256 `c4a6b876047fd7fb472edf4ebd63cfac7c3b958a7cae7c106e8f038ca6308c45`.
- `af_aoede.bin` — 522,240 bytes; SHA-256 `4a004c33430762e2461eedb2013fad808ef4ab3121f5300f554476caf58d8361`.
- `af_bella.bin` — 522,240 bytes; SHA-256 `f69d836209b78eb8c66e75e3cda491e26ea838a3674257e9d4e5703cbaf55c8b`.
- `af_heart.bin` — 522,240 bytes; SHA-256 `d583ccff3cdca2f7fae535cb998ac07e9fcb90f09737b9a41fa2734ec44a8f0b`.
- `af_jessica.bin` — 522,240 bytes; SHA-256 `a240a5e3c15b43563d6e923bdca8ef5613a23471d9b77653694012435df23bd8`.
- `af_kore.bin` — 522,240 bytes; SHA-256 `9be5221b6a941c04b561959b8ff0b06e809444dcc4ab7e75a7b23606f691819e`.
- `af_nicole.bin` — 522,240 bytes; SHA-256 `cd2191ab31b914ed7b318416b0e4440fdf392ddad9106a060819aa600a64f59a`.
- `af_nova.bin` — 522,240 bytes; SHA-256 `18778272caa0d0eebaea251c35fd635f038434f9eee5e691d02a174bd328414f`.
- `af_river.bin` — 522,240 bytes; SHA-256 `00a2bcf82b1d86e8f19902ede58c65ccf6c0e43b44b7d74fad54e5d8933c9c30`.
- `af_sarah.bin` — 522,240 bytes; SHA-256 `4409fbc125afabacc615d94db5398d847006a737b0247d6892b7a9a0007a2f0a`.
- `af_sky.bin` — 522,240 bytes; SHA-256 `4435255c9744f3f31659e0d714ab7689bf65d9e77ec1cce060f083912614f0b9`.
- `am_adam.bin` — 522,240 bytes; SHA-256 `162b035ed91cfc48b6046982184c645f72edcdd1b82843347f605d7bf7b15716`.
- `am_echo.bin` — 522,240 bytes; SHA-256 `3968b92c3c4cd1c4416dbded36c13eaa388a90d5788d02a13e4d781f5f8cf3c3`.
- `am_eric.bin` — 522,240 bytes; SHA-256 `e8b5be17edd1e3636901ce7598baafe2dc8dd8ff707a0c23bf9e461add7e2832`.
- `am_fenrir.bin` — 522,240 bytes; SHA-256 `c27989f741f7ee34d273a39d8a595cc0837d35f5ced9a29b7cc162614616df43`.
- `am_liam.bin` — 522,240 bytes; SHA-256 `52403be32fd047c6a44517cb0bcd6b134f2a18baa73e70ef41651e0eab921ade`.
- `am_michael.bin` — 522,240 bytes; SHA-256 `1d1f21dd8da39c30705cd4c75d039d265e9bc4a2a93ed09bc9e1b1225eb95ba1`.
- `am_onyx.bin` — 522,240 bytes; SHA-256 `da5d135b424164916d75a68ffb4c2abce3d7d5ccc82dd1ee6cf447ce286145e6`.
- `am_puck.bin` — 522,240 bytes; SHA-256 `fcf73c989033e9233e0b98713eca600c8c74dcc1614b37009d5450ff4a2274a0`.
- `am_santa.bin` — 522,240 bytes; SHA-256 `61150cf726ab6c5ed7a99f90a304f91f5a72c00c592e89ec94e5df11c319227a`.
- `bf_alice.bin` — 522,240 bytes; SHA-256 `08afa6ba24da61ea5e8efa139e5aadc938d83f0a6da5a900adaf763ac1da5573`.
- `bf_emma.bin` — 522,240 bytes; SHA-256 `669fe0647f9dd04fcab92f1439a40eeb4c8b4ab1f82e4996fe3d918ce4a63b73`.
- `bf_isabella.bin` — 522,240 bytes; SHA-256 `3754352c4aaa46d17f27654ab7518d65b62ad6163a0f55a5f4330c2da2c4e94f`.
- `bf_lily.bin` — 522,240 bytes; SHA-256 `5e0ee32ebe64a467124976b14e69590746f1c4ce41a12b587a50c862edfea335`.
- `bm_daniel.bin` — 522,240 bytes; SHA-256 `6b3194bbceffb746733cbc22c8f593dd44e401a71d53895a2dca891bc595a1e8`.
- `bm_fable.bin` — 522,240 bytes; SHA-256 `f889083196807b4adb15e9204252165f503b8d33d3982e681c52443c49d798f1`.
- `bm_george.bin` — 522,240 bytes; SHA-256 `c4b235a4c1f2cd3b939fed08b899ce9385638b763f7b73a59616c4fc9bd6c9bc`.
- `bm_lewis.bin` — 522,240 bytes; SHA-256 `b8f671cef828c30e66fdf0b0756a76bba58f6bb3398cbbf27058642acbcedb97`.
- `ef_dora.bin` — 522,240 bytes; SHA-256 `f66ec66bd295acb18372e37008533a9a3228483ccd294e7538d5d9294ac9a532`.
- `em_alex.bin` — 522,240 bytes; SHA-256 `27809e9eafdcbcfff90a3016c697568676531de2a2c39cee29c96c7bd6b83e95`.
- `em_santa.bin` — 522,240 bytes; SHA-256 `ad43b774e1ca24d05c6161297d8aeb770ac3d29bb95daf516727af5f7d543683`.
- `ff_siwis.bin` — 522,240 bytes; SHA-256 `a35f5675ad08948e326ae75fd0ea16ba5d0042e4f76b5f3d1df77d0a48c54861`.
- `hf_alpha.bin` — 522,240 bytes; SHA-256 `040be6a4425411cc01fda5fd06693c76bfa78572632852bc8cda9c99232ffb56`.
- `hf_beta.bin` — 522,240 bytes; SHA-256 `cd83ae0bb9b2e4e4fb92b4973bd8d1822ca0036d3c498bf4fc89aa8e33917cc7`.
- `hm_omega.bin` — 522,240 bytes; SHA-256 `b02d9222d9ed00ce26b302173a862c2c93f96cc40b5c422b8d14910b9ff34137`.
- `hm_psi.bin` — 522,240 bytes; SHA-256 `644daf88ba8aeb7bd08950bbdcd4453bb280864e49dc4df93fabc6be32e03f37`.
- `if_sara.bin` — 522,240 bytes; SHA-256 `409b69248798fcdc2542330c76953d230710f19b057e59cb82fdc3c4cf71265c`.
- `im_nicola.bin` — 522,240 bytes; SHA-256 `bc578e510d52a96d6940d46f12e96d7b3df00905dbea075113226d100e6e1ab0`.
- `jf_alpha.bin` — 522,240 bytes; SHA-256 `56b479360aad9f367aeb8cef908f9201cf48b4555e488c5f4590c9dfcd978bb6`.
- `jf_gongitsune.bin` — 522,240 bytes; SHA-256 `0f1181f3772d27b7c12aaf4bcd71e31b186c4146e330d074a3dc64ee392af396`.
- `jf_nezumi.bin` — 522,240 bytes; SHA-256 `13cb71eebb0b48739d444558322aa35a8c9a489b80e1e631f14d2e6aea93026b`.
- `jf_tebukuro.bin` — 522,240 bytes; SHA-256 `29c6c0561b4288d59639677bebe7533c919743d5ea68d0d2ae992644beea6696`.
- `jm_kumo.bin` — 522,240 bytes; SHA-256 `09e959d239724c734d65661f06f14cdabcddfd476bfaaad905a937099ae9e64f`.
- `model.onnx` — 325,532,232 bytes; SHA-256 `8fbea51ea711f2af382e88c833d9e288c6dc82ce5e98421ea61c058ce21a34cb`.
- `pf_dora.bin` — 522,240 bytes; SHA-256 `3da7b5b2d91847ebf5646f57631af6ececae3c29a89cd300f06edf9aa6cfe9ee`.
- `pm_alex.bin` — 522,240 bytes; SHA-256 `0175c753f59c54e7fd5a995bedef0c5ff2fb67e0043dd3dcb2ae74ec2acbeb2a`.
- `pm_santa.bin` — 522,240 bytes; SHA-256 `8b012db3185778afe2e45a62cbad69db73021774fe68dda634bcc748a982eede`.
- `tokenizer.json` — 3,497 bytes; SHA-256 `77a02c8e164413299b4b4c403b14f8e0e1c1b727db4d46a09d6327b861060a34`.
- `zf_xiaobei.bin` — 522,240 bytes; SHA-256 `5dde6e1c9c4f12c8b327bc29c0cee361a23b52b952c04636858ba637ec66e640`.
- `zf_xiaoni.bin` — 522,240 bytes; SHA-256 `08892b62a39af0a615cd0581238db7e19e44c578e8fa0bfd0e586e93327d9cba`.
- `zf_xiaoxiao.bin` — 522,240 bytes; SHA-256 `03adb5d5e3ddd88b047954e974e651cb0a4b524c985057e5d872e962c7be1169`.
- `zf_xiaoyi.bin` — 522,240 bytes; SHA-256 `bc1555c5c486099196ac254bae5e0bb543c121952a3092f50b7d8724f1bc36b3`.
- `zm_yunjian.bin` — 522,240 bytes; SHA-256 `de48a00bdbf3649f07162269a2b6e0513604389bfac8a2e6c75cb34b323ad6fa`.
- `zm_yunxi.bin` — 522,240 bytes; SHA-256 `7243892fb4e560d47014090ddf010f8b8b790f3c6b029ff82b2ac06aa4e27c8b`.
- `zm_yunxia.bin` — 522,240 bytes; SHA-256 `6b2b8fc15b3df19a368daebe5c581c7fabf433ee5b8a17ffd6b3d723cff8936d`.
- `zm_yunyang.bin` — 522,240 bytes; SHA-256 `261e2c89470534dbbcb8fd98b8fdc495ec94063d9bb6c8277f7be43cccba3f42`.

#### Dereverb room model and corresponding source

- dereverb-room — GPL-3.0 weights declared by anvuew in the
  [pinned model card](https://huggingface.co/anvuew/dereverb_room/blob/0b85f5b80b7f779b2dfe80f33a1b35b38af9376d/README.md).
  Hugging Face documents model-card metadata as its supported license declaration.
  The unmodified declaration and full GNU GPL version 3 text are retained in
  [`LICENSES/local-models/`](LICENSES/local-models/README.md).
  Soundscaper's conversion changes the checkpoint into an ONNX graph with an
  explicit spectrum boundary; application code supplies the spectrum preparation
  and waveform reconstruction. The weights are not retrained. This conversion
  was prepared on 2026-09-12 and remains under GPL-3.0, without warranty.
  Version 1.0.0: `network.onnx`, 120,133,400 bytes, SHA-256
  `da957df2e796612cb77c76ec3f026b8fa7c750a0792ab7cb971df192f368e820`.

The complete [corresponding-source archive](https://assets.soundscaper.org/models/dereverb-room/1.0.0/corresponding-source.tar.gz)
is also available from the model download server: 135,886,483 bytes, SHA-256
`ca86ebde5d248f92a7c9ae1ce599586f592e930ebdeb4fdf876ff3f7d1c47c73`.
It includes the original checkpoint, configuration, upstream converter sources,
Soundscaper conversion sources, frozen dependencies, fixtures, and licenses.
Its README commands reproduced the exact published ONNX bytes from a clean
extraction and passed source-framework parity. Public download verification and
the reproduction receipt are retained in `evidence/model-source-publication/`.

The original editable checkpoint and model configuration are available without
charge at upstream revision `0b85f5b80b7f779b2dfe80f33a1b35b38af9376d`:

- [dereverb_room_anvuew_sdr_13.7432.ckpt](https://huggingface.co/anvuew/dereverb_room/resolve/0b85f5b80b7f779b2dfe80f33a1b35b38af9376d/dereverb_room_anvuew_sdr_13.7432.ckpt),
  118,128,452 bytes, SHA-256
  `2edec521f09e26341c1923dc82c8c52dbc86478b42b9999f679535743c970cb3`.
- [dereverb_room_anvuew.yaml](https://huggingface.co/anvuew/dereverb_room/resolve/0b85f5b80b7f779b2dfe80f33a1b35b38af9376d/dereverb_room_anvuew.yaml),
  1,991 bytes, SHA-256
  `c37e3039521d79cd1daff129857f69fa80c6a1f383a0fe8cda757f2dfc5032f8`.

The converter is [MSS_ONNX_TensorRT at
43d939e7671d8ff6cf1922f98c2f2e4b56908e47](https://github.com/ZFTurbo/MSS_ONNX_TensorRT/tree/43d939e7671d8ff6cf1922f98c2f2e4b56908e47),
MIT, Copyright © 2024 Roman Solovyev (ZFTurbo). Its complete notice is retained
alongside the GPL text. The source archive is 21,820,038 bytes, SHA-256
`2b17e00308e602eaaff9fc8a8f0c8517bcff7cc6af8fe566108b13a40c6a83e8`.
The Soundscaper source release containing this notice also supplies the conversion
implementation and locked dependencies in
[`scripts/models/milestone-7-conversion-tool/`](scripts/models/milestone-7-conversion-tool/),
the exact recipe in
[`config/milestone-7-model-conversion-execution.json`](config/milestone-7-model-conversion-execution.json),
and [reproduction instructions](docs/operations/local-models/conversion-reproduction.md).
The reviewed release payload binds that recipe to its committed source revision.

Keep these source directions next to the downloadable model and preserve the
license, attribution, modification notice, and access to the corresponding source
when redistributing it. GPL-3.0 section 6(d) permits equivalent source downloads
from another server with clear directions, while the distributor remains
responsible for their continued availability. Installation additionally requires
the reviewed catalog entry.

The model card identifies convolutional room responses generated with
pyroomacoustics. The dry training corpus and any base-checkpoint lineage are
unknown; no complete training-data provenance or additional author approval is
claimed.

The vendored design system's `MusescoreIcon.ttf` at
`vendor/audacity-design-system/components/src/assets/fonts/MusescoreIcon.ttf`
is updated from Muse Framework commit `6fb1f4c1ac19f7e484c3cc044de96f1c604864f4`,
byte-identical to [`framework/ui/data/MusescoreIcon.ttf`](https://github.com/musescore/muse_framework/blob/6fb1f4c1ac19f7e484c3cc044de96f1c604864f4/framework/ui/data/MusescoreIcon.ttf)
(SHA-256 `3d228a208b7e6e2ad8bae76eaea5974ba1776d7a4c9473b278c9536cee24e645`).
The browser uses the deterministic 74,988-byte WOFF2
derivative (SHA-256
`68e7341223d0ca88f5980074fd7ab59a350a640ae419f3b26d889dfec8442dad`),
generated by pinned `wawoff2` 2.0.1; the unmodified TTF is retained as its build input.
Copyright (C) MuseScore/Audacity and others. The retained upstream
[`LICENSE.txt`](LICENSES/muse-framework-icons-LICENSE.txt) supplies GPLv3 terms
and its font-embedding exception, described upstream as the GNU Freefont
License. These upstream terms replace the original design-system package's
MIT metadata for the font. Exact source, derivative and license byte lengths
and SHA-256 pins live in `config/musescore-icon-font.json`; verify them and the
deterministic derivation with `npm run build:musescore-icon-font -- --check`.

The browser editor also ports the MuseScore framework icon-code inventory from
`framework/ui/view/iconcodes.h` at MuseScore framework commit
`6fb1f4c1ac19f7e484c3cc044de96f1c604864f4` (GPL-3.0-only). The port retains the
upstream notice and source hash in
`vendor/audacity-design-system/components/src/Icon/icon-codes.ts`; the editor's
`src/common/editor/audacity-iconcodes.js` re-exports this shared inventory.

Except for identified third-party portions under compatible licenses, the repository is distributed under AGPL-3.0-only. Before deploying the FFmpeg core, the release process must archive the exact corresponding source and build configuration alongside the deployed version and verify the enabled codec libraries and their notices.

## Native AEP format fixtures

The unmodified AE-generated binary/XML test pair in `tests/fixtures/native-aep/`
comes from ArtCraft/EffectCraft Corpus commit
`97262276f625afdeeb61787e4cbb74b3f17af510`, authored by vangel76.
This distribution selects the MIT license; copyright, license, notice and
per-file attribution are retained beside the fixtures. These are test data,
not shipped application assets. The TypeScript reader is independently
implemented using published format facts; no EffectCraft code is vendored.
## EBU libear speaker rendering

The browser and desktop renderer bundles include EBU libear 0.9.0, commit
`2db69f8fcea0bc5db8a78e14a9c2ae6ed4283c15` (Apache-2.0; Copyright 2019
The libear Authors), Eigen `3147391d946bb4b6c68edd901f2add6ac1f31f8c`
(MPL-2.0 and retained permissive notices), xsimd
`c1247bffa8fc36de7380a5cd42673a3b32f74c97` (BSD-3-Clause), Boost 1.92.0
(BSL-1.0), and Emscripten 3.1.64's permissively licensed linked runtimes.

The Soundscaper wrapper and adapters are AGPL-3.0-only. Complete source archive
URLs and hashes, local source and license pins, and the artifact hash are in
`src/common/editor/ear/source-manifest.json`. Full notices and upstream license
texts are retained in `src/common/editor/ear/THIRD_PARTY_NOTICES.txt`, emitted
as an asset referenced by the delivery report. Rebuild with `npm run build:ear`
and verify with `npm run audit:ear`. See `src/common/editor/ear/NOTICE.md`.

## VoiceFixer speech restoration

VoiceFixer is by Haohe Liu and collaborators. The original checkpoints are
published under [CC-BY-4.0](https://zenodo.org/records/5600188); inference code
is [MIT](https://github.com/haoheliu/voicefixer). The selected ONNX conversion
is by TigreGóticoLda, from the Apache-2.0
[audiosronnx converter](https://github.com/TigreGotico/audiosronnx/tree/e31e2207dbaf452f9696d056d3931b64cfe36a13).
It changes artifact representation and fixes the analysis window to five
seconds. Its MIT model-card declaration is retained alongside the original
checkpoint CC-BY-4.0 grant and attribution. This product adds bounded windowing,
resampling, crossfades and exact center alignment; it does not claim to recover
the original unclipped waveform exactly.

The immutable source revision, exact artifact identities and full notice texts
are recorded in `config/voicefixer-model-source.json` and
`LICENSES/local-models/voicefixer-*`. Model Manager downloads the exact ONNX
conversion and mel filters as optional artifacts. Public readback is recorded
in [the VoiceFixer publication receipt](evidence/local-model-publication/voicefixer.json).

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| `analysis.onnx` | 282016051 | `113d24062c5c9f87293a4e4771fbd4930136ccdff87ccbe6a6cb47726fc9cae9` |
| `vocoder.onnx` | 132905282 | `51b513f2e5510bd7d1e61d255015d47e2fc7b5af95eb35f25b6e5030446c5310` |
| `mel_filters.npy` | 524928 | `d534ace99f19552fadd89d07d8cef0e3ff398b608ed2247c975c153b95b17f04` |
