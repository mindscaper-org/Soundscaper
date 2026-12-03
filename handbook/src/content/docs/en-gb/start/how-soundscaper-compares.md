---
title: "How Soundscaper compares"
description: "Compare Soundscaper Web and Desktop with Audacity 4 and Adobe Audition for recording, editing, mixing, delivery, and interchange."
sidebar:
  order: 3
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gpt-5.6-luna"},"factPacketSha256":"40b04dc035c478e31f5993fb39598506f3eb95c39c7e3a1ec2696a05cef304b5","model":"gpt-6-luna","modelProvider":"codex-subagent","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"40b04dc035c478e31f5993fb39598506f3eb95c39c7e3a1ec2696a05cef304b5","targetLocale":"en-GB"} -->

Soundscaper re-implements Audacity 4 on the web and adds a production layer on
top of it. Adobe Audition is the commercial post-production tool both are
usually measured against. This page compares Soundscaper Web, Soundscaper
Desktop, Audacity 4, and Audition so you can tell which edition already does
the job you have.

## How to read this page

Each cell starts with a color-coded symbol, followed by the detail that
qualifies it:

- <span class="verdict verdict--yes" role="img" aria-label="Supported">+</span> — supported or applies
- <span class="verdict verdict--partial" role="img" aria-label="Limited">~</span> — limited scope, platform-dependent, or reachable through a workaround
- <span class="verdict verdict--no" role="img" aria-label="Unavailable">/</span> — unavailable or not applicable

Read the notes alongside the symbols. An optional plug-in, model, or codec
installation does not by itself make a supported desktop capability limited;
the note names what you need to install. Web and Desktop have separate columns
so a browser restriction does not reduce the desktop rating.

Rows describe capabilities, not menu commands. For the exact command inventory
see [Commands and shortcuts](/reference/generated/commands/), and for what each
product enables see
[Product capabilities](/reference/generated/product-capabilities/).

### Where these claims come from

- **Soundscaper** rows come from this repository: its product capability profiles, runtime action manifest, export-format registry, and browser and desktop codec-support checks.
  Native desktop payloads are built by repository CI or by the target’s packaging. A package enables a feature only after the exact matching output is prepared and verified; these rows say when a payload is still required.
- **Audacity 4** rows start from the upstream inventory pinned in this repository, `4.0.0` at commit `4c177d43`, and include user-visible changes through the official [`4.0.1` release](https://github.com/audacity/audacity/blob/Audacity-4.0.1/CHANGELOG.txt), at commit `d82386ce`. A feature recorded upstream but left disabled or excluded from the menu with a comment is identified that way. If it appears in neither the verified inventory nor the release notes, it is marked as absent from that material, not permanently absent. Sample drawing, clip-gain envelopes, and legacy project import are also documented in the [official 4.0 changelog](https://www.audacityteam.org/changelog/) and [clip-gain manual](https://www.audacityteam.org/manual/clips/clip-gain/).
- **Audition** rows come from Adobe's published documentation for the current
  release. They are not verified against a running build.

## Platform and terms

| Capability | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Licence | + — AGPL-3.0-only | + — AGPL-3.0-only | + — GPL, open source | / — proprietary and closed |
| Cost | + — free | + — free | + — free | / — Creative Cloud subscription |
| Runs in a browser | + — Chromium, Firefox, and WebKit | / — packaged application | / — desktop only | / — desktop only |
| Desktop builds | / — use the browser edition | + — Windows and Linux on x64 and ARM64, macOS on ARM64 | + — Windows (installer or portable), macOS, Linux | ~ — Windows and macOS, no Linux |
| Works with no account | + — no account exists | + — no account exists | + — sign-in only for audio.com | / — signed-in subscription required |
| Cloud project storage | / — excluded by the local-first design | / — excluded by the local-first design | + — save and share through audio.com | ~ — Creative Cloud files, sessions do not sync |
| System requirements | + — runs wherever a current browser runs | + — Windows, Linux, or macOS on the supported desktop architectures | ~ — raised materially over Audacity 3 | ~ — professional workstation class |

## Project and session model

| Capability | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Native project format | + — `.sscape`, a lossless portable archive | + — `.sscape`, a lossless portable archive | + — `.aup4` | + — `.sesx` |
| Opens Audacity projects | + — AUP, AUP3, and AUP4 import; AUP3 and AUP4 export | + — AUP, AUP3, and AUP4 import; AUP3 and AUP4 export | + — AUP, AUP3, and AUP4 import; AUP4 export, no AUP3 export | / |
| Non-destructive clip timeline | + | + | + | + — multitrack editor |
| Dedicated single-file editor | + — source waveform editor in Clip properties | + — source waveform editor in Clip properties | ~ — edits apply in place in the timeline | + — waveform editor |
| Mono and stereo content on one track | + — a track holds either | + — a track holds either | / — a track is mono or stereo | / — channel format is fixed per track |
| Nested track folders | + — any depth, undoable, with routing | + — any depth, undoable, with routing | / | ~ — submix buses only, no folder tracks |
| Project bin | + — organises files and doubles as a clipboard | + — organises files and doubles as a clipboard | / | ~ — the Files panel lists open files |
| Autosave and crash recovery | + — autosave, locks, and recovery envelopes | + — autosave, locks, and recovery envelopes | + | + |
| Markers and named regions | + — first class, with navigation and ripple behaviour | + — first class, with navigation and ripple behaviour | ~ — label tracks | + — markers and ranges |
| Tempo and time-signature maps | + — ordered maps resolved sample-accurately | + — ordered maps resolved sample-accurately | ~ — one project tempo and signature | ~ — one session tempo |

## Recording

| Capability | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Multitrack recording | + — several sources at once | + — several sources at once | ~ — one input device at a time | + — multi-input and multichannel interfaces |
| Microphone and desktop audio together | ~ — built in where the browser and operating system expose display audio | + — microphone plus Windows desktop loopback; other systems use a loopback input | / | ~ — needs an operating-system loopback device |
| Timed recording | + | + | + | / |
| Sound-activated recording | + — with a settable threshold | + — with a settable threshold | + — with a settable threshold | / |
| Count-in before the take | + — tempo-map aware, handles compound metre | + — tempo-map aware, handles compound metre | ~ — lead-in recording | ~ — pre-roll as part of punch and roll |
| Punch recording | + — one transaction, default and routed capture | + — one transaction, default and routed capture | / | + — punch and roll |
| Loop recording into takes | + — one lane per pass, appended to the same group | + — one lane per pass, appended to the same group | / | ~ — takes on one clip, chosen from a list |
| Take comping | + — audition, promote, edit comp regions, flatten as one undoable edit | + — audition, promote, edit comp regions, flatten as one undoable edit | / | / — no comp editor |
| Input monitoring and metering | + | + | + | + |

## Timeline editing

| Capability | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Ripple edit variants | + — per clip, per track, and all tracks, on cut and delete | + — per clip, per track, and all tracks, on cut and delete | + — the same three, on cut and delete | ~ — ripple delete on a selection or gap |
| Split, join, and split at silences | + | + | + | ~ — split and trim, no clip join |
| Clip groups | + | + | + | + |
| Clip gain | + | + | + | + |
| Per-clip pitch and speed | + — adjust, render, or reset | + — adjust, render, or reset | + — adjust, render, or reset | ~ — stretch stays editable, pitch is an effect |
| Follow tempo changes | + — clips stretch when the map moves | + — clips stretch when the map moves | + | / |
| Beat-aware quantisation and groove | + — warp maps with adjustable groove strength | + — warp maps with adjustable groove strength | / | / |
| Snap to zero crossings | + | + | + | + |
| Sample-level drawing | + | + | + — available when zoomed to individual samples | + — in the waveform editor |
| Keyboard-only editing | + — every edit primitive has a navigation action | + — every edit primitive has a navigation action | + — edit actions, the timeline, and track vertical rulers are keyboard-navigable | ~ — extensive shortcuts, some panels need the mouse |

## Spectral work and restoration

| Capability | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Spectrogram view | + — with per-track settings | + — with per-track settings | + — with per-track settings | + — frequency and pitch displays |
| Frequency-bounded selection | + | + | + | + — marquee and lasso |
| Spectral brush | + | + | + | + — paintbrush and spot healing |
| Delete or amplify a spectral region | + — both as direct actions | + — both as direct actions | + — both as direct actions | ~ — apply an effect to the selection |
| Repair short damage | + — Repair | + — Repair | + — Repair | + — Auto Heal and Spot Healing Brush |
| Broadband noise reduction | + — with a captured profile | + — with a captured profile | + — with a captured profile | + — Noise Reduction, Adaptive Noise Reduction, DeNoise |
| De-reverb | / — desktop assistance only | + — Reduce Reverb, with optional model and engine installed | / | + — DeReverb |
| Click, hum, and sibilance tools | ~ — Click Removal and De-esser; no dedicated hum remover | ~ — Click Removal and De-esser; no dedicated hum remover | ~ — Click Removal only | + — DeClicker, DeHummer, DeEsser, Click/Pop Eliminator |
| Diagnostics panel | ~ — Find Clipping as an analyser | ~ — Find Clipping as an analyser | ~ — Find Clipping as an analyser | + — diagnostics with per-issue repair |

## Effects and plug-ins

| Capability | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Built-in effect suite | + — Audacity-derived effects, bundled Nyquist plug-ins, and first-party effects such as Bitcrusher and De-esser | + — Audacity-derived effects, bundled Nyquist plug-ins, and first-party effects such as Bitcrusher and De-esser | + — 30 built-in effects in the pinned build | + — around fifty, including multiband dynamics |
| Real-time effect rack per track | + — a wider real-time set than upstream | + — a wider real-time set than upstream | + | + — sixteen slots per clip, track, and master |
| Parametric EQ | + — a new parametric EQ with automatable bands | + — a new parametric EQ with automatable bands | ~ — Filter Curve and Graphic EQ | + — parametric, graphic, and FFT filters |
| Effect presets | + — apply, save, import, export | + — apply, save, import, export | + — apply, save, import, export | + |
| Macros and batch chains | + — saved macro library with templates | + — saved macro library with templates | / — the pinned build comments the Macros menu out | + — Favourites and Batch Process |
| Third-party plug-in formats | / — native plug-ins require Desktop | + — VST3, CLAP, AU, LV2, Linux LADSPA, and Vamp; platform-specific, with consent and containment | + — VST3, AU, LV2, and Nyquist, with a plug-in manager | ~ — VST3, and AU on macOS, no CLAP or LV2 |
| Nyquist scripting | + — bundled plug-ins and the Nyquist prompt | + — bundled plug-ins and the Nyquist prompt | + — bundled plug-ins and the Nyquist prompt | / |
| Sandboxed effect packages | ~ — reviewed WebAssembly packages, one ships and external ones are fenced | ~ — reviewed WebAssembly packages, one ships and external ones are fenced | / | / |
| Virtual instruments | / | / | / | / |

## Mixing, routing, and automation

| Capability | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Mixer with channel strips | + | + | ~ — track controls and a master track | + |
| Buses and submixes | + — nested, with cycle validation | + — nested, with cycle validation | / | + — bus tracks |
| Sends | + — pre and post fader, multiple assignments | + — pre and post fader, multiple assignments | / | + — pre and post fader |
| VCA groups | + | + | / | / |
| Sidechain input | + | + | / | + — through sends |
| Cue and control-room mixes | + | + | / | / |
| Plug-in delay compensation | + — playback, monitoring, buses, sidechains, render, and freeze | + — playback, monitoring, buses, sidechains, render, and freeze | ~ — not exposed in the pinned sources | + |
| Automation lanes | + — gain, pan, mute, sends, buses, and plug-in parameters | + — gain, pan, mute, sends, buses, and plug-in parameters | ~ — clip-gain envelopes; no track or effect lanes | + — volume, pan, and effect parameters |
| Automation modes | + — read, trim, touch, latch, and write | + — read, trim, touch, latch, and write | / | ~ — read, write, latch, and touch, no trim |
| Curve shapes | + — line, hold, and curve | + — line, hold, and curve | ~ — clip-gain envelopes only | + — linear and spline |
| Track freeze | + — freeze, unfreeze, and commit without losing state | + — freeze, unfreeze, and commit without losing state | / | ~ — bounce to a new track |

## Metering and analysis

| Capability | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Loudness meter | + — EBU R 128-style, with history | + — EBU R 128-style, with history | / — a Loudness Normalisation effect but no meter | + — Loudness Radar to ITU-R BS.1770 |
| Phase and correlation meter | + | + | / | + — phase meter and analysis |
| Surround metering | + | + | / | ~ — up to 5.1 |
| Spectrum plot | + — Plot Spectrum | + — Plot Spectrum | ~ — registered, but the pinned build comments it out of the Analyze menu | + — Frequency Analysis |
| Clipping and RMS in the waveform | + — project toggles with per-track RMS overrides | + — project toggles with per-track RMS overrides | + — both, toggled per project | ~ — clip indicators, RMS in Amplitude Statistics |
| Speech-intelligibility contrast | + — Contrast analyser | + — Contrast analyser | ~ — registered, but the pinned build comments it out of the Analyze menu | / |

In Soundscaper, open a track's **Track visualization** menu to toggle **Half-wave** or
**Show RMS in waveform**. The default view, 3-band crossover frequencies, and
spectrogram settings are in **Edit → Preferences → Track display**.

## Channels and immersive audio

| Capability | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Channels per file | + — up to 32 for PCM formats | + — up to 32 for PCM formats | ~ — mono and stereo tracks | + — up to 32 in the waveform editor |
| Surround mixing | + — beds up to 7.1.4 | + — beds up to 7.1.4 | / | ~ — up to 5.1 |
| Object-based audio | + — objects alongside beds | + — objects alongside beds | / | / |
| ADM authoring and passthrough | + — BW64/ADM with conformance checks | + — BW64/ADM with conformance checks | / | / |
| Binaural render | + — a named binaural model | + — a named binaural model | / | ~ — binauraliser for ambisonics |
| Ambisonics | / | / | / | + — first order, with a VR panner |

## File format support {#file-format-support}

`/` means unavailable in the reviewed workflows. `?` means the exact codec or container remains unverified.
`+` means import and export. `~` means import only or export only. Hover for the direction, codec limits, and any extra software required.

| Format | Soundscaper<br>Web | Soundscaper<br>Desktop | Audacity<br>4.0.2 | Audition<br>27.0 | Ardour<br>9.10 | REAPER<br>7.86 | Hindenburg<br>Pro 2 | Pro Tools<br>Studio 2026.11.1 | SoundCraft<br>0.20.1 | FL Studio<br>2026 | Ableton Live<br>13 Suite (beta 26) | Bitwig Studio<br>6.1 | Apple Logic Pro<br>13.0 for Mac | Cubase Pro<br>16.0.5 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| WAV | + | + | + | + | + | + | + | + | + | + | + | + | + | + |
| AIFF | + | + | + | + | + | + | + | + | + | ~ — Edison | + | ~ — Import | + | + |
| Sound Designer II (SD2) | / | / | / | ~ — Import | ~ — Import on macOS | + — :: Reading and writing depend on the platform and file metadata. | / | ~ — Import on macOS | / | / | ~ — Import on macOS | / | ? — SD2 | / |
| BWF | + | + | ~ — Import :: Reads BWF audio. Generic WAV export does not write broadcast metadata. | + | + — :: Official binaries read BWF and can write broadcast metadata in WAV exports. | + | + — :: Imports Broadcast Wave via drag-and-drop and can include Broadcast Wave metadata in WAV export. | + | + — :: WAV bounces carry a Broadcast Wave time reference. | / | + — :: Imports and exports Broadcast Wave, including large audio files. | / | + | + |
| RF64 | + | + | + — :: Available through Other uncompressed files. | + | ~ — Import :: The reviewed audio export registry offers WAV and W64. Ardour can also record to RF64. | + | / | + | + | / | + — :: Imports and exports audio files above 4 GB, including RF64. | / | / — :: CAF / ADM alternatives. Ordinary PCM bounce does not document generic RF64 output. | + |
| BW64 | + | + | ~ — FFmpeg :: Import only. Requires the optional FFmpeg library. | / | / | + | / | ~ — Import :: Generic BW64 input is supported. ADM BWF has its own row. | ~ — Import :: Large-file output uses RF64. | / | / | / | / — :: ADM BWF is covered separately. | / — :: ADM BWF is covered separately. |
| ADM BWF | + | + | / | / | / | / — External plug-ins | / | + — :: Dolby Atmos ADM master import and export. | / | / | / | / | + — ADM BWF64 | + — ADM export |
| FLAC | + | + | + | + | + | + | + | / | + | + | + | + | ~ — Import | + |
| WavPack | + | + | + | / | / | + | / | / | / | + — Edison :: FL Studio reads WavPack and exports it from the included Edison editor. | / | / | / | / |
| MP2 | + | + | + | + | / | ~ — Import :: The reviewed format list documents MP2 reading. | + | / | ~ — Import | / | / | / | / | ~ — Import |
| MP3 | + | + | + | + | + — :: Official binaries include encoding support; source/distribution builds depend on their libsndfile or FFmpeg configuration. | + | + | + | ~ — Import | + | + — 320 kbps CBR | + | + | + |
| Opus | + | + | + | / | + — :: Ogg Opus export is enabled in official binaries; other builds require a suitable libsndfile version. | + | + | / | ~ — Import | / | / | ~ — Export :: Bitwig documents Opus output. Its import list omits Opus. | / | + — SpectraLayers Go :: The included standalone edition imports and exports Opus. |
| Ogg Vorbis | + | + | + | + | + | + | / | / | ~ — Import | + | ~ — Import | + | / | + |
| Musepack (MPC) | / | / | ~ — FFmpeg :: Import only. Requires the optional FFmpeg library. | ? — MPC :: Adobe lists MPC. Its older format guide associates the extension with libsndfile, which reads Akai MPC sampler audio. | ~ — FFmpeg :: Import only. Copy the file into the project by dragging it from the file manager. This route uses FFmpeg. | / | / | / | / | / | / | / | / | / |
| AAC (M4A) | + | + | + — FFmpeg :: Requires the optional FFmpeg library. | ~ — Import :: Standalone export requires a separate Adobe Media Encoder handoff. | ~ — FFmpeg :: Import only. | + — :: OS / FFmpeg encoder. Available encoders and containers depend on the platform and configured video/FFmpeg backend. | + | + — Mac :: M4A export is documented on macOS; AAC in a MOV file is a separate video-bounce option. | ~ — Import | + | ~ — Import on macOS :: AAC sound in exported video is a separate workflow. | ~ — Import | + | ~ — Import :: Cubase reads M4A. The included SpectraLayers Go extension offers AAC export. |
| AAC-LC (ADTS) | + | + | + — FFmpeg | ~ — Import | ~ — FFmpeg :: Import only. Copy the file into the project by dragging it from the file manager. This route uses FFmpeg. | ~ — Import | ? — ADTS :: Hindenburg confirms AAC import. Its documentation leaves ADTS framing unspecified. | ~ — Import | ~ — Import | / | / — :: Live documents AAC sample import in M4A or MP4 on macOS. | ? — ADTS :: Bitwig documents AAC import. Raw ADTS is unspecified. | ? — ADTS :: Apple lists AAC imports and describes ADTS in its system documentation. The Logic manual leaves ADTS framing unspecified. | ? — ADTS :: SpectraLayers Go lists AAC. ADTS framing and AAC profiles are unspecified. |
| HE-AAC v1 (M4A) | ~ — Import :: Depends on the browser AAC decoder. | + | ~ — FFmpeg :: Import only. Requires the optional FFmpeg library. | ~ — Import | ~ — FFmpeg :: Import only. | ~ — FFmpeg :: Import only. | ~ — Export :: The M4A AAC export options include HE-AAC. | ? — HE-AAC :: Avid lists M4A AAC. The profiles for import and bounce are unspecified. | ~ — Import · AAC-LC :: The decoder recovers the AAC-LC core. | ? — HE-AAC :: FL Studio documents AAC in M4A. The HE-AAC profile is unspecified. | ? — HE-AAC :: Ableton documents AAC in M4A on macOS. The HE-AAC profile is unspecified. | ? — HE-AAC :: Bitwig documents AAC import. The HE-AAC profile is unspecified. | ? — HE-AAC :: The Logic guide lists AAC for import and M4A bounce. It leaves the supported AAC profiles unspecified. | ~ — Import |
| AC-3 | + | + | + — FFmpeg | ~ — Import | ~ — FFmpeg :: Import only. Copy the file into the project by dragging it from the file manager. This route uses FFmpeg. | ~ — FFmpeg :: Import only. Supported containers include MP4 / Matroska. | / | / | ~ — Import | / | / | / | / — :: Apple directs surround AC-3 encoding to Compressor or another external encoder. | + — SpectraLayers Go :: The included standalone edition imports and exports AC-3. |
| E-AC-3 (Dolby Digital Plus) | + | + | + — FFmpeg | ~ — Import | ~ — FFmpeg :: Import only. Copy the file into the project by dragging it from the file manager. This route uses FFmpeg. | ~ — FFmpeg :: Import only. Supported containers include MP4 / Matroska. | / | / | ~ — Import · 5.1 :: Decodes up to 5.1 channels. | / | / | / | ~ — Export · Atmos MP4 :: Logic exports Dolby Digital Plus with Atmos in an audio-only MP4. | / |
| Dolby AC-4 L4 (MP4) | / | / | / | / | / | / | / | / | / | / | / | / | ~ — Export :: Exports a Spatial Audio mix for playback checks. | / |
| DTS Core | + | + | + — FFmpeg | / | ~ — FFmpeg :: Import only. Copy the file into the project by dragging it from the file manager. This route uses FFmpeg. | ~ — FFmpeg :: Import only. Supported containers include MP4 / Matroska. | / | / | / | / | / | / | / | / |
| DTS-HD | / | ~ — FFmpeg :: Import only. Requires a compatible external FFmpeg installation. | ~ — FFmpeg :: Import only. Requires the optional FFmpeg library. | / | ~ — FFmpeg :: Import only. Supported containers include MP4. Copy the file into the project by dragging it from the file manager. This route uses FFmpeg. | ~ — FFmpeg :: Import only. Supported containers include MP4 / Matroska. | / | / | / | / | / | / | / | / |
| Meridian Lossless Packing (MLP) | + | + | + — FFmpeg | / | / | ~ — FFmpeg :: Import only. Supported containers include Matroska. | / | / | / | / | / | / | / | / |
| Dolby TrueHD | + | + | + — FFmpeg | / | ~ — FFmpeg :: Import only. Supported containers include MP4. Copy the file into the project by dragging it from the file manager. This route uses FFmpeg. | ~ — FFmpeg :: Import only. Supported containers include MP4 / Matroska. | / | / | / | / | / | / | / | / |
| WMA Standard | + | + | + — FFmpeg | ~ — Import on Windows | ~ — FFmpeg :: Import only. Copy the file into the project by dragging it from the file manager. This route uses FFmpeg. | ~ — Import | / | / | / | / | / | ~ — Import | / | ~ — Import on Windows |
| WMA Lossless / Voice / Professional | ~ — Import :: Unprotected files only. | ~ — Import :: Unprotected files only. | ~ — FFmpeg :: Import only. Requires the optional FFmpeg library. | ? — Windows DLMS :: Adobe lists WMA imports through DLMS on Windows. The import guide leaves these three profiles unspecified. | ~ — FFmpeg :: Import only. Copy the file into the project by dragging it from the file manager. This route uses FFmpeg. | ~ — FFmpeg :: Import only. | / | / | / | / | / | ? — WMA :: Bitwig documents WMA import. Support for Lossless, Voice, and Professional profiles is unspecified. | / | ~ — Import on Windows · WMA Pro :: Steinberg identifies WMA Professional. The Cubase guide leaves the Lossless and Voice profiles unspecified. |
| AMR-NB / AMR-WB | + | + | + — FFmpeg :: Available modes depend on the FFmpeg build. | / | ~ — FFmpeg :: Import only. Copy the file into the project by dragging it from the file manager. This route uses FFmpeg. | ~ — FFmpeg :: Import only. Supported containers include MOV. | / | / | / | / | / | / | / | / |
| AMR-WB+ | / | ~ — Import :: The opt-in desktop development decoder supports raw `.wb+` mono core audio. | / | / | / | / | / | / | / | / | / | / | / | / |
| aptX Classic / aptX HD | + | + | + — FFmpeg | / | / | / | / | / | / | / | / | / | / | / |
| G.711 A-law / μ-law (WAV) | + | + | + — :: Available through Other uncompressed files. | ~ — Import · libsndfile :: Adobe documents compressed WAV input. Its bundled libsndfile decodes A-law and μ-law WAV. | ~ — Import · libsndfile | ~ — Import · μ-law WAV | ? — G.711 :: Hindenburg documents WAV import and export. The G.711 codec is unspecified. | / | ~ — Import | + — Windows ACM :: WAV import and Edison compressed-WAV export use the installed Windows G.711 codec. | / — :: Ableton excludes A-law and μ-law WAV samples. | ? — G.711 :: Bitwig documents WAV import and export. The G.711 codec is unspecified. | / — :: Apple lists A-law and μ-law under CAF in Logic’s supported format guide. | / |
| Dialogic VOX | / | / | ~ — Export :: For export, select RAW and VOX ADPCM under Other uncompressed files. | ~ — Import | / | / | / | / | / | / | / | / | / | / |
| G.722 / G.723.1 | + | + | + — FFmpeg | / | ~ — FFmpeg :: Import only. Supported containers include WAV. Copy the file into the project by dragging it from the file manager. This route uses FFmpeg. | ~ — FFmpeg :: Import only. Supported containers include Matroska. | / | / | / | / | / | / | / | / |
| G.726 | + | + | ~ — FFmpeg :: Export only. Requires the optional FFmpeg library. | / | ~ — FFmpeg :: Import only. Supported containers include WAV. Copy the file into the project by dragging it from the file manager. This route uses FFmpeg. | ~ — FFmpeg :: Import only. Supported containers include Matroska. | / | / | / | / | / — :: Ableton excludes G.726 ADPCM in WAV and AIFF-C files. | / | / | / |
| G.729 | ~ — Import | ~ — Import | ~ — FFmpeg :: Import only. Requires the optional FFmpeg library. | / | ~ — FFmpeg :: Import only. Supported containers include WAV. Copy the file into the project by dragging it from the file manager. This route uses FFmpeg. | ~ — FFmpeg :: Import only. Supported containers include Matroska. | / | / | / | / | / | / | / | / |
| ATRAC | ~ — Import :: ATRAC1 in AEA and ATRAC3 or ATRAC3plus in WAV and OMA. | ~ — Import :: ATRAC1 in AEA and ATRAC3 or ATRAC3plus in WAV and OMA. | ~ — FFmpeg :: Import only. Requires the optional FFmpeg library. | / | ~ — FFmpeg :: Import only. Copy the file into the project by dragging it from the file manager. This route uses FFmpeg. | ~ — FFmpeg :: Imports ATRAC3 in AVI. | / | / | / | / | / | / | / | / |
| Matroska audio | ~ — Import :: Standalone `.mka` depends on the available browser decoder. | ~ — FFmpeg :: Import only. Standalone `.mka` requires compatible external FFmpeg. | + — FFmpeg | / | / — :: The FFmpeg import path requires a duration for the audio stream. The tested MKA files report only a container duration. | ~ — FFmpeg :: Imports standalone `.mka` files. | / | / | ~ — Import | / | / | / | / | / |
| REX / REX2 | ~ — Import :: Mono and stereo imports (`.rex`, `.rcy`, `.rx2`, `.rex2`) preserve source tempo. **Source monitor** shows read-only slice guides on the clip’s waveform. | ~ — Import :: Mono and stereo imports (`.rex`, `.rcy`, `.rx2`, `.rex2`) preserve source tempo. **Source monitor** shows read-only slice guides on the clip’s waveform. | / | / | / | ~ — Import | / | ~ — Import | / | ~ — Import | ~ — Import | / | ? — REX :: Older Logic versions documented ReCycle import. Support in Logic Pro 13 remains unverified. | ~ — Import :: Requires the REX Shared Library. |

**Soundscaper Web (M4A).** AAC-LC encoding requires browser WebCodecs support.

See the [export format reference](/reference/generated/formats/) for codec and container limits.

Format sources include [Audacity’s FFmpeg guide](https://www.audacityteam.org/manual/installing-ffmpeg/), [Audition’s import reference](https://helpx.adobe.com/ca/audition/using/supported-file-formats.html), [REAPER’s readable and writable formats](https://www.reaper.fm/about.php) and [Bitwig’s feature list](https://www.bitwig.com/feature-list/).
[FFmpeg](https://ffmpeg.org/general.html#Supported-File-Formats_002c-Codecs-or-Features) · [libavformat](https://ffmpeg.org/ffmpeg-formats.html#Raw-muxers)
[Audition](https://helpx.adobe.com/audition/desktop/importing-recording-and-playing/supported-file-formats.html) · [libsndfile](https://libsndfile.github.io/libsndfile/formats.html) · [Logic Pro](https://help.apple.com/pdf/logicpromac/en_US/logic-pro-mac-user-guide.pdf#page=315) · [Logic Pro Atmos MP4](https://help.apple.com/pdf/logicpromac/en_US/logic-pro-mac-user-guide.pdf#page=1019)
[Pro Tools](https://kb.avid.com/pkb/articles/en_US/Knowledge/Pro-Tools-Audio-File-Type-and-Session-Support) · [Cubase Pro](https://www.steinberg.help/r/cubase-pro/16.0/en/cubase_nuendo/topics/importing_audio_and_midi/importing_audio_and_midi_supported_compressed_audio_file_formats_r.html?contentId=IMaiM7RTON49ptS5MG3nXQ) · [SpectraLayers Go](https://download.steinberg.net/downloads_software/SpectraLayers_13/help/Go/_spectralayers_editions_comparison.html)
[SoundCraft](https://github.com/storytold/soundcraft/blob/v0.20.1/docs/file-format-parity.md) · [Hindenburg PRO](https://hindenburg.com/academy/guides/guides-hindenburg-pro/) · [Hindenburg PRO 2.05 AAC / BWF](https://www.amazona.de/test-hindenburg-pro-daw-fuer-sprachproduktionen/#export-und-publizieren)
[FL Studio WAV](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/fformats_sample_wav.htm) · [Edison](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/plugins/Edison_3.htm) · [Windows ACM](https://learn.microsoft.com/en-us/windows/win32/multimedia/microsoft-corporation-product-identifiers) · [Ableton Live](https://help.ableton.com/hc/en-us/articles/211427589-Supported-Audio-File-Formats) · [Bitwig Studio](https://www.bitwig.com/userguide/latest/exporting_audio/)
[Ardour 9.10 FFmpeg](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/ffmpegfileimportable.cc#L53-L101) · [Ardour 9.10 M4A](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/ffmpegfilesource.cc#L74-L92) · [REAPER 7.x](https://www.reaper.fm/download-old.php?ver=7x) · [REAPER 7.86](https://dlx.reaper.fm/userguide/html/)
[Audacity 4.0.2 Raw Data](https://github.com/audacity/audacity/blob/7472497768314bcd4c641ef6dc91e366d92b2fcc/src/appshell/qml/Audacity/AppShell/appmenumodel.cpp#L941-L956) · [Audacity VOX export](https://manual.audacityteam.org/man/other_uncompressed_files_export_options.html) · [Audition CS5.5 formats](https://helpx.adobe.com/jp/audition/kb/cpsid_90374.html) · [libsndfile MPC](https://github.com/libsndfile/libsndfile/blob/1.2.2/src/command.c)
[FL Studio REX](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/fformats_sample_rex.htm) · [Ableton Live REX](https://help.ableton.com/hc/en-us/articles/115001134410-Supported-sample-formats) · [Cubase Pro REX](https://www.steinberg.help/r/cubase-pro/16.0/en/cubase_nuendo/topics/importing_audio_and_midi/importing_audio_and_midi_importing_recycle_files_t.html) · [Logic Pro 10.1 ReCycle](https://help.apple.com/logicpro/mac/10.1/en.lproj/lgcpa4f450b1.html)
[Ardour 9.10 SD2](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/audiofilesource.cc#L340-L350) · [Pro Tools SD2](https://apps.avid.com/ProToolsHelp/versioncurrent/enu/Content/Pro%20Tools%20Reference%20Guide/Part3_Sessions_Projects_Tracks/Audio_Conversion_on_Import.htm) · [Logic Pro SDII](https://support.apple.com/en-ie/111899)


## Export and delivery

| Capability | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Custom encoder settings | ~ — per-format controls; custom FFmpeg arguments are unavailable | ~ — per-format controls; custom FFmpeg arguments are unavailable | + — a custom FFmpeg target | + — per-format options |
| Export queue | + — pause, cancel, retry, and reorder | + — pause, cancel, retry, and reorder | / — Export Multiple is one sequential operation, not a job queue | ~ — Batch Process without queue control |
| Stems and alternates in one pass | + — queued together with the mix | + — queued together with the mix | ~ — Export Multiple writes each track separately, but does not queue the mix and alternate renders together | ~ — one mixdown per stem |
| Region-by-region delivery | + — mastering sequences with per-region metadata, gaps, and fades | + — mastering sequences with per-region metadata, gaps, and fades | + — Export Multiple writes each labelled region to its own file | + — export markers to separate files |
| Loudness normalisation on export | + — part of the delivery plan | + — part of the delivery plan | ~ — run the effect first | + — Match Loudness |
| Dither and channel mapping | + — explicit controls | + — explicit controls | ~ — dither in preferences | + — explicit controls |
| Delivery report | + — itemised per job | + — itemised per job | / | / |
| Render queue survives a restart | / — persistent render recovery requires Desktop | + — restarts from byte zero with a crash journal | / | / |

Soundscaper Desktop can use configured FFmpeg for its supported export formats;
the current editor does not expose arbitrary FFmpeg arguments or every FFmpeg
encoder. See [Export formats](/reference/generated/formats/) for the registered
targets. Audacity's [export workflow](https://www.audacityteam.org/manual/getting-started/export-your-audio/)
adds formats through an optional FFmpeg installation. Audition offers a fixed
set of file writers and an [Adobe Media Encoder handoff](https://helpx.adobe.com/uk/audition/desktop/saving-and-exporting/saving-exporting-files1.html).

## Interchange with other tools

| Capability | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Audacity projects | + — AUP, AUP3, and AUP4 in; AUP3 and AUP4 out with a compatibility report | + — AUP, AUP3, and AUP4 in; AUP3 and AUP4 out with a compatibility report | + — AUP, AUP3, and AUP4 import; AUP4 export, no AUP3 export | / |
| Audition sessions | / — SESX import requires Desktop | ~ — `.sesx` audio import with an omission report; no export | / — no SESX import in the pinned build | + — native |
| EDL | ~ — CMX3600-class export, no import | ~ — CMX3600-class export, no import | / | / |
| OpenTimelineIO | ~ — export only | ~ — export only | / | / |
| FCPXML | ~ — export only | ~ — export only | / | + — import and export |
| DAWproject | + — import and export, with an exchange report | + — import and export, with an exchange report | / | / |
| OMF | / | / | / | ~ — import and export |
| Round-trip with a video editor | ~ — hands the same project to Framescaper without copying media | ~ — hands the same project to Framescaper without copying media | / | + — Dynamic Link with Premiere Pro |
| Labels and markers exchange | + — import and export | + — import and export | + — import and export | + — marker lists |

For Audition `.sesx` import, see [Project files](/projects-and-data/project-files/)
for which audio settings transfer and what the report marks as omitted.

## Video

| Capability | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Import video for reference | + — on the timeline, with linked audio | + — on the timeline, with linked audio | / | ~ — one video track, preview only |
| Video timeline editing | ~ — basic editing, the full surface is Framescaper | ~ — basic editing, the full surface is Framescaper | / | / |
| Video export | ~ — MP4 and WebM where browser WebCodecs support the required codecs | + — MP4 and WebM with a verified desktop codec provider | / | / — audio only |
| Compositing, grading, and effects | ~ — in Framescaper, on the same project | ~ — in Framescaper, on the same project | / | / |

## Machine assistance

Desktop assistance is supported after installing optional model weights and a
matching native engine; these workflows are unavailable in Web.
Model Manager installs both; see [Local assistance](/reference/generated/local-assistance/)
for the available workflows and models.

| Capability | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Speech enhancement | / — desktop assistance only | + — with optional model and engine installed | / | + — Enhance Speech |
| Transcription and diarisation | / — desktop assistance only | + — with optional models and engines installed | / | / — transcripts live in Premiere Pro |
| Source separation into stems | / — desktop assistance only | + — with optional model and engine installed | / | / |
| Automatic ducking | + — Auto Duck effect | + — Auto Duck effect | + — Auto Duck effect | + — Essential Sound ducking |
| Beat and shot detection | / — beat detection requires Desktop; shot detection is in Framescaper | ~ — beat detection with an optional model; shot detection is in Framescaper | / | ~ — Remix retimes music automatically |
| Runs entirely on your machine | + — local browser processing; no model inference | + — local processing and offline inference after model installation | + — no inference at all | ~ — some features process in Adobe's cloud |
| Models are optional and removable | / — no model installation in Web | + — separately downloaded, digest-pinned, deletable | + — nothing to install | / — bundled with the application |

## What the differences add up to

Audacity 4 is a single-pass editor. It has no buses, no sends, no
track or effect automation lanes, and no macros in the pinned build. Its
clip-gain envelopes provide volume automation within a clip. Soundscaper keeps that
editing model and adds track and effect automation, mixing, and delivery on top,
plus recording, video, and interchange work that Audacity does not attempt.

Audition still leads on restoration depth, on Premiere Pro round-trips, and on
ambisonics. Where Soundscaper leads is immersive delivery, project handling, and
the fact that it runs in a browser on hardware neither of the others supports.

If you already work in Audacity, see
[project files and Audacity interchange](/projects-and-data/project-files/) for
how to move a project across.
