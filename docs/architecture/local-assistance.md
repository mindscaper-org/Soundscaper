# Local assistance architecture

Local assistance is an optional, desktop-only workflow layer shared by
Soundscaper and Framescaper. It proposes edits from media the user explicitly
selected; it is not required for deterministic editing, project portability,
or delivery. Removing every model and helper leaves a complete editor.

Inference never runs in the browser. Web builds can retain and edit accepted
ordinary project state and authenticated transcript references, but cannot
install models or start analysis. The model manager and every assistance
workflow are reached through menus and loaded lazily; there is no permanent
toolbar, panel, badge, account, hosted inference service, or implicit download.

The machine-readable catalog, runtime manifests, licensing register, security
matrix, and project schema remain the executable authorities. This document
explains how those contracts fit together. Model selection and evidence are
listed in [local-model provenance](../reference/local-model-provenance.md).

## Runtime boundary

All native inference is main-owned and pathless from the renderer. Main
authenticates the exact runtime, model, platform, and file grants before it
starts work. Dedicated inference workers and real-time denoising helpers import
native code; the renderer receives opaque job, claim, stream, and progress
identities rather than filesystem or module paths.

| Runtime family | Current responsibility |
| --- | --- |
| Sherpa ONNX | Parakeet speech recognition, Silero voice-activity detection, the pyannote/ERes2Net diarization pair, GTCRN/DPDFNet enhancement, and VoxLock voice isolation |
| ONNX Runtime | Alignment, enhancement, VoiceFixer restoration, Basic Pitch music transcription, separation, tagging, beats, accurate shots, detection, saliency, OCR, text/image embeddings, and Kokoro speech synthesis |
| whisper.cpp | Multilingual Whisper recognition through a fixed-argument, no-shell CLI |
| llama.cpp | Optional Qwen editorial generation with grammar-constrained JSON |
| Kokoro offline G2P | Pronunciation preprocessing, including GPU-capable learned English Tok2Vec/tagger inference |
| External FFmpeg | Model-free fast shot detection through the separately admitted `scdet` command and live canary |

Target packages generate and authenticate Sherpa ONNX 2.0.1, ONNX
Runtime 1.29.0, whisper.cpp v1.9.3, and llama.cpp b10509 closures for the five
maintained desktop targets: macOS ARM64, Linux x64 and ARM64, and Windows x64
and ARM64. Every newly built neural runtime provides a GPU option and portable
CPU fallback. The catalog models use these four neural runtime families;
the separate Kokoro G2P helper also accelerates its learned English POS models.
New runtime archives authenticate the available providers per target:

| Engine | macOS ARM64 | Windows x64 / ARM64 | Linux x64 | Linux ARM64 |
| --- | --- | --- | --- | --- |
| ONNX Runtime | CoreML, native WebGPU | Native WebGPU | Native WebGPU | Native WebGPU |
| whisper.cpp / llama.cpp | Embedded Metal | Vulkan | Vulkan | Vulkan |
| Sherpa ONNX | CoreML, native WebGPU | Native WebGPU | Native WebGPU | Native WebGPU |
| Kokoro G2P learned English models | Native WebGPU | Native WebGPU | Native WebGPU | Native WebGPU |

Existing menu-invoked assistance operations prefer the installed archive's
authenticated GPU providers, then CPU. Native WebGPU runs inside the desktop
worker; this does not enable browser inference. Provider initialization or
device-execution failures can fall back to CPU within the same authenticated
runtime. Windows and Linux Whisper/Qwen archives contain a portable CPU
executable and a separately authenticated Vulkan executable under `gpu/`. The CPU
executable does not link the Vulkan loader, so an absent loader or unusable GPU
can fall back to CPU. Vulkan requires the system loader (`vulkan-1.dll` on Windows
or `libvulkan.so.1` on Linux) and a compatible vendor graphics driver. Those host
dependencies are outside the authenticated archive. The macOS embedded Metal
path is unchanged. Cancellation, invalid inputs, invalid outputs, and
authentication failures do not permit retries. Older archives without provider
metadata retain their legacy CPU fallback; new builds may not omit GPU support.
DirectML and CUDA are not packaged.

Sherpa is rebuilt from pinned source on every target against the reviewed ONNX
Runtime 1.29.0 core and WebGPU plugin. Its recognizer, VAD, segmentation, and
speaker-embedding sessions receive the same authenticated provider selection.
Generic ONNX archives rebuild their Node-API binding on all five targets to
register that plugin, retaining CoreML on macOS. An isolated executable probes
the authenticated plugin before resident WebGPU initialization; device selection
checks that plugin's library identity. The plugin binary, MIT license, third-party
notices, build recipes, and generated native files are part of each affected
authenticated closure. GPU construction or
inference failure releases supported native resources before trying the next
provider; CPU retries preserve the selected inputs and model.

The English pronunciation path keeps the exact spaCy Tok2Vec/tagger weights,
features, tokenizer, and Misaki rules. Its Thinc matrix products use a small
C-ABI shim with native ORT WebGPU, while remaining operators retain the existing
CPU implementation. The shim, isolated device probe, ORT core/plugin, notices,
and source provenance are sealed inside the G2P archive. Windows ARM64's frozen
Python helper uses the existing x64 process emulation, so its in-process GPU
libraries also use x64. Dictionary-based pronunciation paths retain their
existing behavior. The imported CPU PyTorch package does not execute a learned
model because Kokoro's G2P pipeline uses `model=False`; neural speech synthesis
runs separately through ONNX Runtime.

Vulkan builds use digest-pinned Vulkan Headers/Loader and a host shader compiler
built from pinned shaderc, glslang, SPIRV Headers, and SPIRV Tools sources. The
archive binds both executable inventories, build provenance, and upstream notices.
Shaders are embedded during the build; inference downloads no SDK or shaders.

Accelerated provider metadata describes compiled support, not proof that a
particular machine has a usable device or enough GPU memory. GPU behavior and
performance need target-device validation. Publishing these runtime changes
requires **Update AI assets** and refreshed desktop test runtime snapshots;
existing snapshots continue to exercise their pinned CPU closures until refreshed.

Each runtime family is lazy and isolated. Main owns its utility process,
heartbeat, background scheduling priority, cancellation deadline, RSS
observation, crash quarantine, and idle retirement. A quiet family unloads
after two minutes; an intentional unload is not a crash. Battery or serious
thermal pressure can defer a new job for a bounded period, but never pauses a
job already running. Process separation contains crashes; it is not an
operating-system sandbox, and native helper code remains trusted code.

Sherpa recognition jobs admit a four-GiB peak RSS ceiling, matching the published
Parakeet memory floor. Status, VAD, and diarization retain the legacy one-GiB
ceiling. Main enforces the selected ceiling through helper heartbeats; exceeding
it terminates the helper and reports a resource violation.

Enhancement jobs retain the one-GiB RSS ceiling and process channels sequentially
with bounded WAV windows. Their intermediate files live inside main-owned job
staging so forced cancellation removes them with the job. All three Sherpa
enhancers preserve 48 kHz output, channel count, and selection duration. The
worker explicitly resamples GTCRN and VoxLock input to 16 kHz before calling
the denoiser, then resamples its output back to 48 kHz. VoxLock's enrollment
WAV is also conformed to 16 kHz. Each resampler retains history across bounded
chunks and flushes to the exact selected duration. VoxLock shares one enrollment sample
across channels, selected from the loudest three-second window in the first
15 seconds, and refuses shorter or silent selections.
 Speech helper jobs
preserve their main-owned operation identity so private GPU receipts correlate
with the exact operation that requested inference.

Large inputs cross a digest- and byte-length-bound `MessagePort` reservation
into main-private staging. Main captures regular-file identity and hashes the
staged media and model artifacts; the worker rechecks identity, size, and
SHA-256 before use. Results return as authenticated JSON claims over the
reverse data plane. Large bodies never ride the control wire.

Preprocessing belongs to the adapter, not the model. The complete workflow
preserves 16 kHz speech, 48 kHz channel-preserving DeepFilterNet, 44.1 kHz
channel-preserving TIGER, 32 kHz PANNs, and 22.05 kHz Beat This inputs. Long
DeepFilterNet and TIGER jobs spool bounded chunks while remaining under one
whole-selection fence. Both ASR choices consume the reviewed VAD stage;
automatic-language Whisper runs wav2vec2 alignment only after English is
detected.

Every invocation is abortable. Whisper, ONNX Runtime, llama.cpp, and pipelined
stages propagate cancellation to the owned process or next safe chunk boundary.
Termination must satisfy the registered cancellation p95 of at most two
seconds. A hung or malformed runtime is terminated and quarantined rather than
retried through another model.

## Real-time AI denoising rack

The desktop **Effect > Realtime effects** rack picker also offers **AI denoising
(DPDFNet2)**. This is a separate, opt-in rack processor; Enhance Dialogue keeps
its selection-replacing workflow. Install `dpdfnet2-48khz` through Model Manager
first. The rack never downloads a model or runtime implicitly. Saved effects
retain their ordinary enabled/bypass state; web playback requires bypassing this
desktop-only processor.

The processor admits mono and stereo racks at every supported project sample
rate. Source playback first conforms each clip to the graph clock. A stateful
windowed-sinc resampler in the AudioWorklet then converts graph PCM to the
model's 48 kHz clock before inference; a second resampler returns processed PCM
to the graph rate. Both retain their history across quanta, preserve channel
order, and filter frequencies above the destination Nyquist limit. Native PCM
grants remain strictly 48 kHz. Before audio is scheduled,
main authenticates the installed model and runtime and grants a bounded PCM
port to a dedicated utility process. Each channel owns one persistent streaming
denoiser. Authenticated GPU providers are tried in fresh processes before CPU
fallback, including fallback when a provider cannot meet the startup speed
probe. Warmup processes 16 hops followed by 64 measured hops for the complete
rack; admission requires mean work of at most 7.5 ms and p99 below 10 ms per
10 ms hop. Warmup histories are reset before real audio.

The AudioWorklet collects 480-frame hops across 128-frame rendering quanta. A
16-slot bounded pool and a fixed 4096-frame delay (85.33 ms at 48 kHz) keep
inference off the rendering thread. At other rates, the delay scales to graph
frames and includes both resamplers' lookahead, rounded up to one graph frame.
Existing mixer PDC accounts for that delay;
hardware I/O adds its own latency. Electron utility ports clone bounded PCM
bodies rather than transferring ArrayBuffers. The renderer UI and main process
do not relay individual audio blocks. A missed deadline or malformed reply
faults the processor and reports the rack error; it never substitutes dry audio
or shifts later results into earlier output slots.

Main admits at most four simultaneous sessions, watches heartbeats and the
one-GiB per-process RSS ceiling, and revokes sessions when the renderer is
destroyed or the app shuts down. Graph disposal closes the PCM port; an idle
helper retires after five seconds. Export/freeze uses the existing clocked PCM
render path with fresh sessions and strict effect-error handling, so a fast
OfflineAudioContext cannot outrun asynchronous inference. Parallel effect-stack
workers do not admit this effect and use the conventional graph instead.

The rack PCM grant is independent of selection-based assistance file grants.
It grants no file picker, capture, microphone, model-installation, or network
authority. It can process only the audio supplied by its authored rack.

Run `node --import tsx scripts/benchmark-ai-denoising.mjs --runtime-root PATH
--manifest PATH --model PATH` against an installed target runtime to measure
the production kernel's portable CPU baseline. It authenticates the runtime
and exact DPDFNet artifact and reports mono/stereo
throughput and hop percentiles; kernel timings do not include IPC or hardware
I/O. The distributed nightly's
`tests/electron/local-assistance-models/denoise-ports.spec.ts` installs DPDFNet2
through the production model manager and exercises the shipped processor,
preload and utility process through a 500 ms UI stall. Mono and stereo cases
run at 44.1, 48 and 96 kHz in both products on every maintained desktop target.
The existing GPU-validation host requires authenticated WebGPU inference;
missing models, processors or GPU support fail rather than skipping the case.
The test records finite, non-silent output and the helper's provider and hop
timings. Physical audio-device qualification remains separate.

## Catalog and availability

Music transcription uses the pinned Basic Pitch ONNX graph with 22.05 kHz mono
input. Its adapter reads bounded overlapping windows and decodes note and onset
rows as they arrive. It accepts up to 30 minutes under a one-GiB helper ceiling.
The owning ONNX loader selects authenticated GPU providers and the portable fallback.
The owned decoder produces discrete pitches, estimated velocities and original
timing; it does not assign instruments, decode pitch bends or quantize rhythm.
Reviewed `midi-notes` output is re-admitted against the selected occurrence and
published through the shared MIDI queue. Original audio is retained; the MIDI
track's standard text metadata retains the model, result and source digests.
Framescaper does not offer this operation.

The asset release workflow verifies Basic Pitch and VoiceFixer public readback
before generating their offered catalog entries. The licensing rows, receipts,
execution cases and model instructions are reviewed and committed together.
See [model publication](../operations/local-models/publish.md).

The versioned, digest-pinned catalog is the authority for what Model Manager
may offer. It binds each model id and version to its upstream revision,
distributable artifacts, byte lengths, SHA-256 values, supported platforms,
memory floor, licensing-evidence row, and immutable EU R2 object identity.

Catalog presence permits authenticated installation and custody, not
execution. A workflow becomes available only when all of these agree:

1. the canonical catalog entry and licensing-evidence digest;
2. every installed model artifact and its content hash;
3. the selected target's authenticated runtime closure;
4. platform and memory admission;
5. project, selection, source, range, timing, and link authority;
6. explicit consent for the requested stages; and
7. any separate machine authority, such as the external-FFmpeg canary.

A missing or mismatched condition returns a typed unavailable result. It never
causes an upstream fetch, implicit installation, substitute model, substitute
runtime, fabricated result, or optimistic capability flag. Catalog
publication, artifact digest, runtime/platform compatibility, selected-media
authority, storage integrity, consent, and result authentication stay fail
closed when the feature is used.

Model Manager installs the user-selected models from the catalog on demand.
Models and native engines remain outside ASAR, auto-update payloads, the Pages
bundle, and JavaScript chunks.

## Model lifecycle

Models live in a content-addressed store in a user-settable filesystem
directory, defaulting to `<userData>/models` on macOS and Windows and
`$XDG_DATA_HOME/Soundscaper/models` on Linux (or
`~/.local/share/Soundscaper/models` when unset). Per-model manifests point at
plain `blobs/sha256-<hex>` files that users can inspect and delete. Model
bytes never live in browser storage or the installation directory.

`Tools > Local Models > Manage Models...` provides model installation and management.
Task commands also offer a scoped download prompt for their missing prerequisites.
Installation is always a direct user action and performs capacity preflight,
bounded resumable range download, streamed hashing, digest verification, and
atomic publication. Downloads are cancellable and an interrupted partial does
not become an installed model. An authenticated offline preseed is supported;
there is no fallback to an unpinned upstream URL.

Explicit model and required-runtime downloads automatically retry transient
connection failures with bounded backoff. Connection and read-idle deadlines
also cover transports that ignore cancellation. Each attempt resumes the exact
retained partial file; a completed partial is verified before publication even
when its connection ended without a clean end-of-stream. Permanent HTTP rejection,
disk errors, and integrity failures remain terminal. Cancellation promptly ends
recovery without installing an incomplete artifact. Diagnostic logs describe
interruption and recovery without exposing the download URL or private path.

The first-party publisher records upstream identity separately from the
distributed artifact. It uses scoped credentials and requires public HEAD,
Range, CORS, and full SHA-256 read-back before catalog output is accepted.
Reproducibly derived ONNX artifacts additionally bind their source digest,
locked conversion environment, recipe, output digest, notices, and
source-framework parity.

Moving the model directory is copy-verify-swap. Startup reconciliation detects
external deletion or corruption without repairing it implicitly. Removing a
model removes its manifest and garbage-collects unreferenced blobs. An app
update may ship a new catalog and mark an installation stale, but it never
silently downloads, replaces, or removes model bytes.

If a task discovers a required model has disappeared, it returns to the download
prompt with an explicit re-download action. Healthy installed dependencies remain
available, the selected model and settings are retained, and successful installation
resumes the task. Stale installed metadata cannot automatically retry the missing model.

Every installed blob carries its offline licence and attribution material.
After installation, inference performs zero network requests. The privacy
workload observes the complete workflow rather than trusting a JavaScript flag;
where the operating system supports outbound blocking it is an additional
defence, not the primary claim.

## Consent and job authority

Task commands in the existing Effect, Analyze, Generate, Edit, and Tools menus
use the current timeline selection. They show configuration only when the task
has editable settings; installed alternative recognizers appear in a model picker,
and a sole installed recognizer is selected automatically. Advanced Local
Processing retains the explicit primitive-operation workflow. The versioned
`AssistanceWorkflow` contract owns the guided recipes
and all sixteen Advanced primitive recipes. Each recipe is a closed stage graph
with slotted inputs and outputs, exact model roles, versioned settings, progress,
and one main-owned consent decision.

Choosing Enhance Dialogue, Reduce Reverb, or Separate Dialogue / Music / Effects
authorizes that selection-replacing effect. These fixed-control commands start
directly, with cancellable progress, and main issues the same request-bound consent
grant without a second confirmation dialog. Advanced operations and workflows
requiring result choices retain their explicit confirmation and review steps.

One aggregate fence binds the job to the project revision, sequence, selected
occurrences, source ids and digests, source ranges, link membership, timing,
warp and retime authority, transcript body, settings, recipe version, model
artifacts, and permitted stage graph. The fence is checked before native work,
before proposal publication, and again before acceptance.

The helper can read only explicitly selected, already persisted media.
Unselected media bytes read must remain zero. Reverse retimes, ambiguous nested
sequences, multicamera ambiguity, live inputs, stale occurrences, changed
source bytes, or an invalid aggregate fence refuse rather than approximate.
VFR and monotonic forward retimes use source-time authority.

Assistance has no camera, microphone, display, picker, capture-grant, or device
permission authority. It cannot initiate capture or consume a live capture.
A stopped recording may be analyzed only after ordinary canonical publication
and a fresh user selection.

Reject, cancel, stale authority, runtime failure, corrupt custody, or review
failure releases staged claims and leaves canonical state unchanged. Jobs are
in-memory rather than restartable; expensive stages checkpoint only rebuildable,
project-isolated derivatives so a rerun can resume coarsely.

## Review and result publication

Every workflow authenticates its proposal before committing it. The three ordinary
audio effects validate and select their fixed outputs internally, then apply one
atomic, undoable edit after revalidating the selection fence. A selection spanning
multiple clips or audio tracks is divided into selected occurrence intersections;
each keeps its own fence and authenticated output. Their sources and commands remain
staged until every occurrence succeeds, and failure or cancellation rolls them all back.
Enhancement and dereverberation replace the selected range; separation replaces it with Dialogue
and adds aligned, audible Music and Effects tracks. Unselected audio and linked
video remain intact. Replacing linked audio detaches its A/V link, restored by undo.
Derived PCM is stored at the project rate so subsequent effects can process it normally;
provenance retains the authenticated model output identity.

Forward audio at a different source sample rate remains eligible. Selection fences
retain native source frames while rendering and placement use project frames;
preparation converts the selected boundaries between those clocks before
resampling to the model's input profile. Publication rechecks both ranges.
Transcript bodies retain the source sample rate and native frame coordinates;
accepted labels and cleanup edits convert those coordinates to project frames.
Model review bounds use the rendered selection's duration, including when the
source rate is higher or lower than the project rate.

Other proposals begin unselected and review surfaces are mutation-free. Cleanup
review retains original/result audition, and crop and highlight proposals remain
transport-backed and editable. Their explicit acceptance revalidates the aggregate fence.

Acceptance publishes through ordinary atomic, undoable commands:

- transcripts and captions become labels plus an authenticated external
  `transcript-v1` body containing canonical word timing, confidence, language,
  and speaker data;
- filler, silence, reaction, beat, tempo, and shot proposals use ordinary
  range, label, tempo, and annotation commands;
- enhancement and Dialogue/Music/Effects stems become ordinary derived audio;
- accepted crops and reframes use existing transform and keyframe authority;
- accepted highlights become editable sequences built from ordinary clips; and
- Qwen contributes only bounded, sanitized title, hook, chapter, and
  explanation fields chosen into an accepted proposal.

Transcript bodies are content-addressed and bind source id, digest, range,
optional video-timing digest, recipe/version, and exact model-artifact digests.
History, reopen, duplicate, managed handoff, and Scape archives retain them. A
missing or corrupt body disables that result without blocking the project;
AUP4 reports its omission explicitly.

`Edit > Transcript-based editing` opens an optional bottom-docked panel. It
authenticates source-bound transcript bodies and projects their word ranges
through the current audio occurrences. Trims, splits, moves, loops,
reverse playback, sample-rate differences, and forward audio warp retain their
existing timing authority. Untimed or zero-duration word inventories fall back
to whole-segment selection. Text and timeline selections share exact frame
ranges; word navigation scrolls without changing zoom.

Transcript deletion prepares per-track ripple ranges, simulates their command
admission, and commits one ordinary history batch. The immutable source body is
retained; surviving occurrences determine the displayed text after edit, undo,
redo, or reopen. The panel's Generate transcript action runs the existing guided
transcription and authenticated acceptance sequentially across available audio
clips. Missing sources and locked tracks are excluded. Each completed clip is
retained if a later job fails or is cancelled; cancellation releases active
native custody. Model installation remains explicit and inference remains
desktop-only.

`Edit > Split by Speaker` reuses accepted speaker-attributed transcript bodies.
It projects whole segments onto the selected audio track or clip, then places
editable copies at the resulting timeline positions. Speaker labels are local
to each analysis. One history batch creates the muted tracks using the existing
media sources and clip timing. The original recording retains the unattributed
audio.

Mix & Render projects accepted transcripts from the selected tracks into each
output's source-frame range. Overlapping passages keep separate bodies so they
can remain editable on the same resulting clip. The render commits the verified
body references with the PCM source and clip edits in one history entry.

Embeddings, OCR and tag indexes, shot tables, saliency and tracker state, and
ranking checkpoints are disposable derivatives. Accepted reframe evidence may
be retained for authenticated deterministic reuse without widening the Scape
schema. Raw, malformed, oversized, nonfinite, stale, unselected, or
wrong-role model output never enters project state; raw Qwen output never
enters `.scape`.

Accepted results remain readable and editable in web Soundscaper and
Framescaper because the browser sees ordinary project state, not an inference
dependency. The web tier exposes neither Model Manager nor a run command.

## Verification

The maintained checks cover catalog and artifact authentication, converted
model parity, runtime manifests, installation and relocation, external-deletion
reconciliation, notices, pathless IPC, malformed messages, crash quarantine,
output claims, consent, stale-fence refusal, proposal reject/accept/undo, and
web custody without inference.

The real-model manifest has 20 cases covering all 22 published model
identities. Nightly-with-tests installs the exact model and packaged runtime,
runs the real worker on that target, and validates typed output. A passing small
fixture proves that exact case, revision, and target; it is not a general model
quality, performance, or device claim. Unsupported combinations must report
typed unavailability.

The nightly editor cases also launch the packaged production main and renderer,
exercise every guided and Advanced recipe through its menu and real preload,
and require measured GPU work for each workflow's models. Project edits
check canonical state, undo, redo, and reopen; index cases exercise search
before and after reopen. Speech generation checks preview playback, insertion,
regeneration, undo, and reopen. The model-free highlight shot stage requires an
admitted optional external FFmpeg; its absence is an explicit skip, separate
from required-model failures.
Editorial acknowledgement checks that generated text remains transient.

The `m7-local-assistance-privacy` workload uses two selected and two deliberately
unselected assets and requires:

- `networkRequestsAfterInstall eq 0`;
- `unselectedMediaBytesRead eq 0`;
- `acceptedDigestMismatches eq 0`;
- `cancellationP95Ms lte 2000`; and
- `canonicalStateLosses eq 0`.

Speech and visual accuracy criteria remain registered separately from proof
that a corpus has been provisioned. Owner-device observations are optional QA,
nonblocking, and never grant runtime authority. No complete five-target
privacy/cancellation result or unrecorded owner observation may be inferred
from package construction, catalog publication, or another target's run.
