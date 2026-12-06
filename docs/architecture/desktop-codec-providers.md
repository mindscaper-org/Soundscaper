# Desktop codec providers

## Outcome

Desktop audio operations resolve an exact operation through these providers, in
order:

1. reviewed codecs distributed with Soundscaper;
2. codecs supplied by the operating system;
3. an external `ffmpeg`/`ffprobe` installation selected by the user.

AAC-LC file export prefers the target's admitted operating-system encoder.
The bundled FDK encoder handles other supported AAC-LC export tuples and
long exports that need the desktop file-streaming path. The same provider
encodes HE-AAC v1 and decodes admitted AAC-LC and HE-AAC v1 files. Other AAC
profiles, unsupported packet layouts, and decodes beyond the bundled input or
PCM-output bounds fall through to FFmpeg.

Browser and desktop renderers can load restricted codec WebAssembly workers
for explicitly selected standalone media formats.

The export dialog lists every supported audio container and all video containers
applicable to the timeline. Availability checks admit the selected format and
settings without removing other choices. An unavailable selection opens a dialog:
missing external FFmpeg offers the existing installer explicitly, while an
installed but incompatible build reports its missing codec components or the
failed settings. Successful installation rechecks the selection. Capability IPC
errors remain check failures and never imply that FFmpeg is absent. The sandbox
preload and main process share the canonical codec capability and settings
validators, including MP3 bitrate strategies and Opus VBR mode.

Desktop packages exclude general-purpose application FFmpeg executables, loose
libav libraries, and the general-purpose FFmpeg WASM core. The separately
reviewed modules define their codec and container allowlists in their source
manifests and adapters.
Electron's separately verified alternate framework libffmpeg remains Chromium
infrastructure. The supported desktop targets remain Windows x64/ARM64, macOS
ARM64, and Linux x64/ARM64. The retired macOS x64 target remains unsupported.

## Current implementation

The shared standalone audio path adds E-AC-3, DTS Core, MLP, Dolby TrueHD,
aptX Classic and HD, AAC-LC in ADTS, G.711 in WAV, and raw G.722, G.723.1
and G.726 to File Import and Export Audio. Raw G.726 uses 32 kb/s in either
byte order, and raw aptX uses a 48 kHz stereo clock. MLP and TrueHD preserve
signed 24-bit PCM and zero-pad very short audio through the first restart
group. Raw G.722 and MPEG-2 Audio Layer II exports add the coverage required
for the encoder delay. The decoder also imports unprotected WMA Professional,
ATRAC1 in AEA, ATRAC3 or ATRAC3plus in WAV and OMA, raw G.729, and the
admitted WAV voice tags. The additional browser import path covers raw
AC-3, AMR, and MPEG audio. MPEG-2 Layer II export uses 16, 22.05 or 24 kHz.
The browser can also export the existing standalone AC-3 profile.

File > Open and File > Import accept Musepack SV7 and SV8 on web and desktop.
File > Export Audio writes SV8 `.mpc` at Musepack quality 5 for mono or stereo
at 32, 37.8, 44.1 or 48 kHz. Both platforms use the pinned r475 Musepack
libraries in workers. Import reports the source sample rate and gapless frame
count and rejects incomplete PCM. Export sends bounded PCM blocks to the encoder
and checks the SV8 stream header and packet sequence before publication. The
corresponding-source archive stages alongside each renderer at
`source/musepack/<WASM SHA-256>.zip`.

**File > Open** and **File > Import** accept Monkey’s Audio (`.ape`) on web
and desktop through the bundled FFmpeg demuxer and decoder. They preserve the
source rate, mono or stereo channels, and APEv2 metadata. Desktop selections
above 32 MiB stage through bounded reads into temporary file storage before
decoding. The legacy worker limits imports to 1 GB and one hour of audio.
It rejects checksum failures, including those seen with some 24-bit files
made at maximum compression by older encoders.

The **Monkey’s Audio (APE)** choice in **Export Audio** uses the Monkey’s
Audio SDK on both platforms. It encodes mono and stereo as signed 24-bit
PCM at Normal compression. The worker streams encoded packets and rewrites
the descriptor and seek table before publication. Exports are bounded to
one hour and 1 GB.

The worker reads regular files of up to 1 GB in bounded ranges. Desktop
picker capabilities of up to 32 MiB use an owned copy. Imports measure the
decoded extent before project publication. Exports keep one encoder active
and transfer each block to the existing temporary export sink. The adapters
authenticate the WebAssembly before use. Browser and desktop packaging
verify the emitted WASM and stage the same digest-addressed
corresponding-source archive.

The desktop audio broker, exact provider order, main-owned settings, and ten
reviewed compressed-audio WebAssembly payloads are implemented. All ten are
registered for linux-x64, linux-arm64, mac-arm64, win-x64, and win-arm64;
mac-x64 is rejected rather than treated as a compatibility alias:

- libFLAC 1.5.0, 154,763 bytes, SHA-256
  `6246c5d6979f25b733e399383004a6a861478802c376d59885a7b2c7130a1584`,
  for bounded FLAC encode/decode through the reviewed signed-24-bit profile;
- libopus 1.6.1 with libogg 1.3.6, 388,526 bytes, SHA-256
  `cc5577fa2a6c74781b7eb57bd754f7d9b50b2355a83d85b0f0cfe96415607dce`,
  for 48 kHz mono/stereo Ogg Opus encode/decode in Audacity's constant,
  variable, and constrained-variable bit-rate modes;
- libvorbis 1.3.7 with libogg 1.3.6, 526,926 bytes, SHA-256
  `cfa42717394ce29f8af676fb0ad7bff632306f75e536211eb85b7cc5aaf09aa0`,
  for 8–192 kHz mono/stereo Ogg Vorbis encode/decode;
- WavPack 5.9.0, 148,868 bytes, SHA-256
  `5197fb8fd8e6cbef210acad11eb2a9dd8395a519b5fd64ba14a1b4978041b0c5`,
  for 8–192 kHz, one-to-eight-channel float32 lossless `.wv`
  encode/decode at reviewed compression level 2 only;
- mpg123 1.33.7, 173,764 bytes, SHA-256
  `1aa30e6e25a9503be94ce3720ce6c4af649b2412c191a6f800f36dd619270bc2`,
  for feed-only float32 MPEG-1 Layer II/III decode at 32, 44.1, or 48 kHz,
  mono or stereo;
- LAME 4.0, 214,198 bytes, SHA-256
  `e8ca1786d95a56ead1fc2294be98ea68d31eed5837abd79d2a3322a0af946c6f`,
  for bounded MPEG-1 Layer III encode at 32, 44.1, or 48 kHz, mono or stereo,
  in Audacity's constant, average, variable, and preset bit-rate modes, with
  only the encoder's reviewed bitrate combinations admitted;
- TwoLAME 0.4.0, 148,312 bytes, SHA-256
  `8b89b6a12eab302c92960865c6b1c7d33df86d6d8760c8549a8ee38a99ef2b30`,
  for bounded CBR MPEG-1 Layer II encode at 32, 44.1, or 48 kHz, mono or
  stereo, with invalid layer/channel/bitrate combinations rejected; and
- FFmpeg 9.0.3 restricted to the WMA and ASF operations, for unprotected,
  single-stream ASF with WMA Standard, Lossless, or Voice audio. WMA Standard
  v2 exports support mono and stereo at 44.1 or 48 kHz, with constant bitrates
  of 64, 96, 128, 160, or 192 kb/s. The encoder pads the last block and supplies
  the final overlap, so a player can report a slightly longer duration. The
  WMA writer emits audio without tags or chapters.

The AC-3 provider decodes baseline A/52 `bsid=8` raw syncframes at 32, 44.1,
and 48 kHz. Standalone encode supports mono, stereo, and 5.1 at 96, 192, and
448 kb/s respectively. Raw `.ac3` files carry full 1,536-sample packets with
encoder priming and final padding. The decode path uses the bounded desktop
audio operation, and export can use the continuous file encoder.

The AMR provider imports and exports RFC 4867 single-channel storage in File
Import and Export Audio. AMR-NB exports `.amr` at 8 kHz and AMR-WB exports
`.awb` at 16 kHz. Import uses the file header to distinguish the two codecs,
including AMR-WB files named `.amr`. Export resamples and mixes to mono and
offers all speech bitrates for the selected codec. The final 20 ms frame is
zero-padded when necessary. Large and realtime exports use the continuous
file encoder. The browser uses the same encoder in its streaming audio
worker. The desktop import bridge uses the bounded PCM result path. The shared
368,992-byte WASM uses OpenCORE AMR 0.1.6 and VisualOn AMR-WB 0.1.3, SHA-256
`fddd1182ebd5c6eb21fc453d6bca44f189dec9979c340d0b92c8e1a4f76b2a78`.

AMR-WB+ development uses the separate `wbplusrust` repository. After `npm ci`,
`npm run --silent fetch:amr-wbplus` prints the absolute path to the executable
for a supported platform. The initial CI release targets Linux x64. The command
downloads the exact GitHub release pinned in
`config/wbplusrust-release.json` and verifies the archive and executable sizes
and SHA-256 digests. It verifies the executable again when reusing a local
copy. CI uses this command when a Node shard selects the AMR-WB+ integration
test.

For local import, start the development desktop app with that path. Use
File > Import to open a raw `.wb+` file.

```sh
decoder="$(npm run --silent fetch:amr-wbplus)"
SCAPE_DEV_WBPLUS_RUST="$decoder" npm run desktop:dev
```

For source development, check out `wbplusrust` alongside Soundscaper.
`npm run build:amr-wbplus` builds that checkout with Cargo, and
`npm run test:amr-wbplus:rust` runs its codec tests. The standalone repository
owns the optional reference build and the pinned source archive.

This path imports the 12.8 kHz low-band core of mono files using the nominal
clock. The main process enforces the audio broker's input and output limits
and supervises the local decoder. Stereo, full-band synthesis, and export are
still in development. Release builds exclude the Rust binary.

Soundscaper desktop MP4 and MOV offer bundled AAC-LC by default and AC-3 as a
second audio option. The picture path produces H.264 with WebCodecs or with a
verified picture-only external FFmpeg operation. Mediabunny muxes the picture
and exact audio packets and records the presented audio interval in an edit list.

File Import uses libsndfile for PCM, floating-point, and supported legacy
encodings in self-identifying audio containers. Desktop tries the standalone
PCM helper first. Both surfaces can use the dedicated WASM worker for inputs
the helper does not cover, including Apple Lossless in CAF and M4A. For M4A,
the importer validates the primary audio track and presents its original ALAC
packets to libsndfile as CAF. It retains the source clock and supports a single
continuous presentation edit. Desktop range-backed imports stage just the
selected packet data. The worker verifies its WASM payload and reads bounded
ranges. BW64 uses the
incremental reader on both surfaces. The project importer owns original-file
attribution, WAV and AIFF markers, and broadcast or ADM metadata. The dedicated
decoders still handle FLAC, Opus, Vorbis, and G.711 in ordinary WAV files.

Desktop File Import also admits `.sd2` audio. Main reads the original
resource fork, a sibling `._<name>.sd2`, or a companion in `.AppleDouble/`
and passes the validated sample geometry to libsndfile's big-endian PCM
reader. The renderer receives an owned WAV range with the original display
name. Desktop mixed export uses the normal PCM render stream and libsndfile's
SD2 writer for 16- and 24-bit output. Main publishes a native resource fork
where available, or an AppleDouble pair with a fresh name on a filesystem
that supports hard links. The staged data and resource forks are complete
before publication. Keep the two files together when moving an AppleDouble
export.

Open **Tools > Import raw data**, select **Dialogic VOX ADPCM**, and set the
recording's sample rate. The default is 8 kHz. Set 6 kHz explicitly for a 6 kHz
recording. Desktop can use the native Dialogic decoder. The shared WASM
conversion handles the additional encodings in the raw import dialog and
hands PCM to the ordinary importer with the original file attribution.

In the audio exporter, **Uncompressed audio** groups the WAV,
Broadcast WAV (BWF), BW64 / ADM, and AIFF headers, plus SD2 on desktop.
**Encoding** shows the sample encodings for the chosen header. Large offline stereo or mono 16- and 24-bit
WAV and AIFF exports can use the native helper for plain PCM. The application
handles dither, container metadata, and the remaining PCM export profiles.
Desktop authenticates the native helper and ships its rebuild inputs in
`licenses/sndfile/`.

**Raw (headerless)** and **Core Audio Format (CAF)** appear in the export format
list on both surfaces. **Other audio formats** contains the other bundled
libsndfile writers. The sample formats and applicable geometry constraints are
defined in `sndfile-formats.ts`. The export worker converts a mapped PCM
render with bounded reads and stages the seekable output in OPFS when available.
**Apple Lossless (ALAC / M4A)** remuxes the CAF encoder’s output into an
audio-only M4A with its sample table before the packets. Both Apple Lossless
exports accept up to 256 MiB of staged PCM because libsndfile retains the
encoded packets in the worker while it builds the CAF packet table. These
writers deliver audio samples. Application-level tags and cue delivery
remain in the existing format-specific writers.

Every bundled payload has a pinned upstream archive or revision, license and
notice closure, Emscripten 3.1.64 recipe, exact-byte staging audit, first-use
identity check, bounded parser/output validation, and a codec canary. The
packaged runtime manifest authenticates each WASM file and the complete
transitive JavaScript module closure that can load it. Canary, preflight, and
execute each use a fresh, supervised Electron utility process; the main process
never imports or executes the codec modules. Main registers the trusted codec
IPC boundary before opening the editor, then prepares the bundled and OS tiers
on the first admitted capability query or execution request. Concurrent requests
share that preparation; canceled or revoked jobs stop waiting without executing,
and application shutdown drains in-flight canaries. An unused codec service
starts no helpers. Canary preparation runs in batches of four, and at most four
helper jobs may be active. Preflight and execute use
private sibling input/output scratch files, a 30-second default deadline with a
five-minute hard ceiling, cancellation that kills the helper, and a bounded
kill-completion deadline. Canary execution has a five-second ceiling. Helper
protocol, exit, output length, and output SHA-256 are checked before admission
or return. WavPack also retains the strict block/checksum authority and
independent stock decoder witness described below.

The existing canary and small-buffer operations retain their 32 MiB request-input
and 128 MiB response-output contract. Bundled MP3, MP2, Opus, Vorbis, 24-bit FLAC,
float32 lossless WavPack, AC-3, AMR, and WMA Standard can export through
continuous sessions. The renderer stages bounded PCM packets through the main
process. A fresh authenticated utility process reads at most 16,384 frames per
invocation. The same codec instance persists through the entire file.
Encoded packets and final header patches are at most 1 MiB each, and the main
process owns the scratch files and serves bounded output ranges. This route
admits up to one hour and 1,000,000,000 final file bytes, with a one-hour execution
deadline, cancellation, progress, and final codec geometry/checksum validation.
Neither input PCM nor encoded output accumulates in one JavaScript or WASM buffer.

Opted-in chapters use the shared MP3 and M4A container writers after native
encoding and before publication. Chapter data stays outside the closed codec
bridge. MP3 chapter tags retain the native scratch file through a bounded range
view, and final file-size warnings include the chapter bytes.

The small-buffer helpers still perform synchronous WASM calls internally. Their
buffers, codec working state, JavaScript copies, and elapsed time do not form one
shared reservation for aggregate helper-process RSS and CPU.

A separate Linux x64 interoperability check built stock WavPack 5.9.0
`wvunpack` from the same pinned commit. It decoded a 1,240,560-byte,
three-channel, 48 kHz multi-block provider output into 2,362,380 bytes of raw
float32 PCM; expected and actual bytes both had SHA-256
`b7f8cd1d8e1a00374f618587eb2c5872fcd250d8686c9cbda0b46e00003ea40f`.
This is a narrow stock-decoder witness, not broad cross-version, cross-platform,
or producer interoperability qualification.

The continuous-session reference additionally generates 172,800,000 frames of
48 kHz stereo silence one packet at a time, writes the final MP3 and FLAC files
to disk, validates them with bounded file reads, then checks their codec,
channels, sample rate, and 3,600-second duration with stock FFprobe and decodes
each entire file with stock FFmpeg. The observed maximum retained PCM packet was
131,072 bytes. MP3's maximum encoded packet was 8,640 bytes and its final file
86,401,152 bytes; FLAC's corresponding sizes were 134 and 757,294 bytes. Run the
reference from the source checkout with:

```sh
SCAPE_LONG_AUDIO_ENCODE_REFERENCE=1 node --test tests/audio-editor-long-compressed-export-reference.test.ts
```

The test pins its stock decoder image by digest and verifies exact MP3 gapless
sample counts and FLAC frame CRCs before invoking the independent decoder.

Windows Media Foundation and macOS ARM64 AudioToolbox source adapters, exact
source inspectors, output validators, and live first-use canaries are implemented
for 48 kHz stereo MP3 and AAC-LC/M4A decode, 48 kHz stereo 160 kbps AAC-LC/M4A
encode, and—on Windows only—48 kHz stereo 192 kbps MP3 encode. The production
workflow now builds the isolated Node-API codec addon target-native on mac-arm64,
win-x64, and win-arm64; it does not link the professional JUCE/device/plug-in
host. The build authenticates the exact Electron 45.2.3 headers and complete
repository source/build-plan identity, runs the native codec canaries, and
records the toolchain and payload digest. macOS applies and verifies only the
identity-free ad-hoc code seal required to execute the addon; it uses no
certificate or trust identity. Windows needs no corresponding seal.
Preparation, beforePack, afterPack, the package-content manifest, and runtime admission
all bind the same exact manifest, payload, target, byte length, and SHA-256. A
supported package build fails closed if that matching target-native result is
absent or changes. Linux uses the bundled AAC provider in the absence of a
uniform OS tier. mac-x64 is rejected at target selection,
build, staging, packaging, and runtime. This Linux development session cannot
execute the Windows/macOS native canaries; each target-native workflow records
what it built and tested and does not check native binaries into Git.

The desktop build compiles the hash-pinned upstream FDK AAC 2.0.3 source into
a standalone, statically linked codec executable for each maintained target.
The frontend exchanges ADTS and interleaved float32 PCM. It decodes admitted
AAC-LC and dual-rate HE-AAC v1 in ADTS and single-track M4A. For implicit SBR,
the decoder reports the reconstructed sample rate before import publishes its
geometry. Parametric stereo and geometry changes fall through to FFmpeg.
The desktop process owns scratch files, PCM limits, M4A mux and demux,
executable identity checks, process deadlines, and cancellation.

Desktop Export Audio offers HE-AAC v1 / M4A for mono and stereo at 32, 44.1 or
48 kHz and 32, 48 or 64 kb/s. The writer stores packet timing at
the AAC core rate, signals dual-rate SBR and PS=0 in the AudioSpecificConfig,
and records the original PCM presentation interval in an edit list. The build
runs an encode/decode canary for each profile, pins the executable and helper
protocol in the app manifest, and ships the exact original archive, frontend,
and notices under `licenses/fdk-aac`.

External FFmpeg CLI support is implemented for matching `ffmpeg`/`ffprobe`
released versions from 4.4 through 9.x (`>=4.4.0`, `<10.0.0`). Main fingerprints
the exact two executable files, probes exact capability sets, quarantines
identity changes, and admits only exact settings-correlated tuples. The runner
hashes both files immediately before and after path-based spawn but does not hold
their file descriptors across spawn, so time-of-check/time-of-use replacement
remains possible. The executable-pair identity does not authenticate dynamically
loaded libraries or any other dependency closure. Fixed no-shell commands,
protocol allowlists, a curated environment, private scratch, and resource bounds
constrain cooperative execution; they are not an operating-system filesystem,
network, RSS, or CPU sandbox. A malicious selected executable retains its
ordinary account and network authority.

Standalone Matroska audio (`.mka`) uses the external FFmpeg tier. The broker
reads the track table to admit the selected codec and maps the first enabled
default audio track, or the first enabled track if none is marked default.
The decoder's PCM determines the source sample rate and channel count.

On desktop, **File > Open** and **File > Import** accept raw Coherent Acoustics
streams (`.dts`) and chunked `DTSHDHDR` files (`.dtshd`). The external provider
requires the matching demuxer and the `dca` decoder. It retains the decoder's
PCM rate and channels for Core, XCh, X96, XBR, and XLL, including XLL streams
without a core. The bounded import bridge accepts up to 32 MiB of compressed
input and 128 MiB of decoded PCM. DTS-ES Matrix retains its matrix-encoded
5.1 channels. Cinema CD-ROM APT-X100 requires a separate decoder.

Desktop external FFmpeg audio imports and exports and keyed video exports have
no fixed file-size cap. Audio selections use bounded file ranges; audio
operations still retain whole input/output buffers and therefore require enough
memory and scratch storage. Large audio requests bypass the 32 MiB input and
128 MiB output utility tiers. Explicit caller output bounds remain enforced,
and browser publication keeps its existing limits.

Edit > Preferences > General shows the canonical location and detected version,
with Browse beside the path and a Rescan action. Install is offered only while
FFmpeg is not ready. A manual selection stays pinned across rescans and installs;
if that pair is missing or incompatible, its failure is reported without
switching to another installation. Automatic discovery probes all detected
pairs and chooses the newest compatible numeric major/minor/patch version,
using discovery order to break equal-version ties. Saved automatic selections
remain automatic on subsequent scans. Legacy saved paths without selection
provenance retain manual priority; Clear followed by Rescan enables automatic
selection again. Installation uses the exact WinGet package id
`BtbN.FFmpeg.GPL.8.1` or an already installed Homebrew binary with
`brew install ffmpeg`. These in-app actions require an existing package manager
and do not bootstrap it or invoke `sudo`.

The Windows setup and macOS PKG also offer an unchecked optional FFmpeg
component. Selecting it authorizes installation of WinGet or Homebrew when
missing, followed by FFmpeg under the desktop user's account. A successful
installer writes a per-user, per-product consent marker; first launch consumes
it and probes the installed executable pair. The Debian package lists FFmpeg
in `Recommends`, not `Depends`. FFmpeg executables remain outside the
application package. See [desktop installers](../operations/desktop-installers.md).

The desktop keyed-video renderer probes the exact video geometry and quality
plus the optional AAC/Opus audio tuple before encoding. It requests
`prefer-hardware` before ordinary WebCodecs admission. The 640x360 video-only
format probe is provisional; actual export probes the complete requested
tuple. Only unavailable or unsupported preflights may fall through to the
current execution-verified external FFmpeg pair. Browser delivery retains its
WebCodecs admission and has no FFmpeg fallback.

The external tier implements the closed desktop keyed-RGBA delivery path:
H.264/AAC in MP4 or MOV and VP9/Opus in WebM. MOV requires external FFmpeg's
`libx264`, `aac`, and `mov` muxer, and always selects the external provider;
browser-native format discovery cannot admit it. CineForm MOV is a separate
desktop delivery using `cfhd`, 10-bit 4:2:2, and optional 24-bit PCM. The
provider verifies the tuple with an encode and FFprobe canary before exposing
it to the Framescaper desktop export dialog. The keyed compositor supplies RGBA
frames at its normal working precision.

**File > Import CineForm as MP4** selects a local CineForm MOV and prepares a
project-owned H.264 MP4 with optional AAC from the first audio track. Main
stages and verifies the selected input inside a private scratch directory,
disables external MOV data references, and checks the converted stream count,
picture dimensions, and video packet count before transferring a temporary
read capability to the ordinary importer. Releasing that capability retires
the scratch copy. This path accepts SDR CineForm 4:2:2 and RGB without alpha.
The original file remains on disk and the project stores the converted media.

For MP4, main prefers
`h264_videotoolbox` on macOS or `h264_mf` on Windows after token eligibility and
an exact execution canary. An unavailable or failed native canary may fall back
to independently verified `libx264`; AAC uses `aac`. The chosen H.264 encoder
stays main-owned, bound to the exact executable-pair admission, and absent from
the closed renderer request wire. VideoToolbox permits its operating-system
software fallback; Media Foundation uses default transform selection. Native
H.264 maps the shared quality/geometry tier to a bitrate with a 64,000-bit/s
floor; x264 retains CRF/preset controls. Both executable hashes are rechecked
before and after candidate canaries and real execution. WebM uses
`libvpx-vp9`/`libopus`. Capability tokens are only a prerequisite. Each exact
format must also pass a live, one-frame 16x16 RGBA plus 48 kHz stereo-audio
canary. The resulting finite MP4, MOV, or WebM structure must validate, then the exact
admitted `ffprobe` must report exactly two streams at indices 0 and 1: 16x16
`yuv420p` H.264 plus 48 kHz stereo AAC for MP4 or MOV, or 16x16 `yuv420p` VP9 plus
48 kHz stereo Opus for WebM, before the format is exposed.
Renderer requests remain pathless and owner-scoped. Main binds video to private
descriptor 3 and optional audio to descriptor 4, creates private scratch and
the output path, and accepts or returns IPC ranges of at most 1 MiB. Admission
allows no more than two sessions globally and one per renderer owner. Fixed
arguments, exact input byte counts, duration/log ceilings, executable
identity checks, cancellation, cleanup, bounded output reads, container
validation, and digest-bound output evidence guard publication.

No bundled or separately shipped operating-system video payload is supplied.
There is no libwebm/libvpx/dav1d/SVT-AV1/libaom payload or AV1 execution path.
The external WebM delivery above is VP9, not AV1. A direct Media Foundation or
VideoToolbox video IPC provider is not implemented: those H.264 adapters run
only through the user-selected external FFmpeg tier. Missing WebCodecs and
verified host capabilities fail closed.

Copyright-license and technical evidence for these components is not patent
clearance or a non-infringement representation for any codec, use, provider,
territory, or distribution method.

## Provider boundary

Desktop audio jobs wait in bounded queues when execution slots are occupied.
Codec IPC retains at most eight waiting jobs, with the existing two running
jobs per renderer and four globally. Its 64 MiB aggregate input budget includes
both running jobs and owned copies retained by waiting jobs; byte exhaustion,
duplicate request IDs, and invalid requests still reject before cloning.
Bundled, OS, and external runners each retain at most eight waiters and preserve
their existing execution concurrency. Cancellation removes queued work before
native staging, while active slots remain held through helper and scratch cleanup.
Queued external operations revalidate their configured executable admission when
they start. Renderer revocation and shutdown cancel and drain their pending work.

- The strict-TypeScript coordinator and main broker own audio decode and encode.
  Renderer WebCodecs is preferred for exact keyed video. A separate closed
  session bridge owns fallback keyed-RGBA H.264/AAC MP4 and VP9/Opus WebM
  delivery through external FFmpeg, including its verified operating-system
  H.264 adapters. Probe, trim, conform, remux, timing, proxy, general
  composed-video operations, bundled video, and direct operating-system video
  API providers have not been migrated to that bridge.
- Select a provider for the exact codec/container/direction/profile/sample or
  pixel-format tuple. Only `unavailable` and `unsupported` preflight results may
  fall through. Cancellation, invalid input, security failure, execution
  failure, or partial output is terminal.
- Keep renderer requests pathless. Main owns executable discovery, file grants,
  scratch storage, process supervision, cancellation, and atomic publication.
- Record the chosen provider, implementation/version identity, capability
  generation, normalized settings, and input/output digests in each bounded
  in-memory receipt. Receipt timing is deliberately `null`; the current broker
  does not claim elapsed-time or padding measurement.

## Linux storage

The desktop application respects the XDG base directories, with separate
`Soundscaper` and `Framescaper` directories. Empty or relative data, cache, and
state overrides are ignored. The defaults are:

| Class | Default directory | Contents |
| --- | --- | --- |
| Configuration | `~/.config/Soundscaper` | Settings and plug-in permissions |
| Data | `~/.local/share/Soundscaper` | Browser projects, models and installed AI engines |
| Cache | `~/.cache/Soundscaper` | Codec scratch, browser caches and downloaded engine archives |
| State | `~/.local/state/Soundscaper` | Delivery queues, authentication sessions, quarantine, logs and crash reports |

The native project library is stored beneath
`$XDG_DATA_HOME/Soundscaper/project-library/v1`, defaulting to
`~/.local/share/Soundscaper/project-library/v1`. Framescaper uses its
own `Framescaper/project-library/v1` directory. Browser IndexedDB and OPFS stay
in the data directory; only disposable Chromium cache directories are linked
to the cache directory. Large audio scratch files do not use `XDG_RUNTIME_DIR`.

Native project, project-copy, and Audacity project save dialogs start in the
configured XDG Projects directory, including localized directory names. Missing
or invalid configuration falls back to `~/Projects`. The directory is created
only when a project save dialog opens; if it is unavailable, the chooser keeps
its existing default. A Projects directory explicitly disabled by pointing to
the home directory keeps the chooser's existing behavior. Ordinary audio exports retain
their existing chooser behavior. These user-selected project files remain
separate from the native managed library in the application's data directory.

Startup migrates the known legacy files from the configuration directory after
acquiring the single-instance lock and before opening services or editor
sessions. Electron-owned profile files move synchronously before Electron
becomes ready. Cross-filesystem copies are verified before source files are removed.
Existing destinations are never overwritten; conflicting or unsupported paths
stop startup with an error so both copies remain available. User-selected model
directories retain their setting. Pending Framescaper render-input carriers
retain their legacy directory until the queue drains, preserving their pinned
filesystem identities; subsequent startups use the state directory. Explicit `--user-data-dir` profiles and
artifact smoke, nightly, and soak runs retain their isolated layout. macOS and
Windows retain their platform storage bases. Current family-v1 native libraries
move from the former `kw.media` folders into each application's data directory;
archived pre-release libraries remain untouched.
