# Time and media architecture

Soundscaper and Framescaper edit audio and video without reducing every
coordinate to seconds. A project instead preserves the domain in which a value
was authored, then resolves that value for a particular runtime consumer.

This document describes the invariants that timing code must preserve. The
implementation, validators, compatibility register, and tests are authoritative
when details differ from this overview.

## Coordinate authorities

The common timeline coordinate is an integer sample frame at the document's
`project.sampleRate`. It is the interchange point for playback, waveform,
navigation, and other audio-clock consumers; it is not the persisted authority
for every kind of time.

Each coordinate has one owning domain:

| Coordinate | Persisted authority |
| --- | --- |
| Absolutely placed audio | Integer timeline sample frames |
| Musically placed audio and markers | Exact rational beats |
| Video placement and extent | Integer sequence frame index and count |
| Video source in/out | Source frames or the source's own timebase |
| Ordinary tempo event | Exact rational beat position |
| Sample-locked tempo event | Integer timeline sample position |
| Signature event | Integer bar index |
| Warp or retime point | An outer-domain/source-domain coordinate pair |

Milliseconds, decimal ticks, and floating-point seconds are presentation or API
values, not stable timeline identities. Boundaries are compared, sorted, and
used as map keys; their representation must therefore be exact and associative.

A clip can contain several authorities at once. Its timeline position, source
in-point, duration, musical anchor, and retime map must not be conflated merely
because a UI can display all of them as timecode.

Branded `SampleFrame`, `VideoFrame`, and `SourceTicks` types make accidental
cross-domain arithmetic visible in TypeScript. Their definitions and the exact
conversion primitives live in
[`timeline-time.ts`](../../src/common/editor/timeline-time.ts).

## Exact values and rounding

The Soundscaper Tracktion command boundary accepts integer project sample
frames on desktop and in WebAssembly. Clip moves preserve the source offset
and duration as they change arrangement position or track. A duplicate
receives new Tracktion item IDs and shares the project-owned source media.
Deleting a clip with the leave-gap command preserves the position of its
neighbors. Each operation is one Tracktion Edit undo transaction.

Tracktion time-range deletion works on the active audio track or all audio
tracks. Leaving a gap preserves the position of surviving audio. Per-clip
ripple closes the gap within each affected clip and leaves later clips in
place. Track ripple also moves later clips by the range length. The same edit
transaction holds each boundary split and placement, including one-frame
ranges.

The Tracktion clipboard belongs to the editor window or browser worker. Copy
and cut retain clip state, source intervals, gaps, and audio lane order in a
detached selection. The clipboard owns its media so replacing the open project
leaves the selection available. Paste remaps Tracktion item IDs and adopts the
media into the destination project. Insert paste splits clips at the insertion
point and shifts the affected tracks in one undo transaction. It rounds copied
endpoints from the same origin when the destination sample rate differs.

Rates, beats, tempo values, and authored curve coordinates use reduced rational
values. Conversions compose the integer numerator before division and use
`BigInt` internally when ordinary integer arithmetic cannot remain exact. This
exactness belongs at edit, validation, and planning boundaries; it is not a
requirement to run per-sample or per-pixel processing with `BigInt`.

Every conversion to an integer names its rounding purpose. The shared policies
are defined in
[`timeline-rounding-policy.ts`](../../src/common/editor/timeline-rounding-policy.ts):

- `point` chooses the nearest representable point.
- `enclosingStart` rounds toward the outside of a range's start.
- `enclosingEnd` rounds toward the outside of a range's end.
- `directional` follows the direction of the edit.

Resolve endpoints from the same absolute origin, then subtract them to obtain a
duration. Do not add independently rounded durations: at fractional frame rates
that accumulates drift and can make adjacent ranges disagree about a boundary.

Rounding is a named semantic decision, not a helper default to copy casually.
New conversions should expose the policy at the boundary where loss of exactness
occurs and test both positive and negative directions where applicable.

## Runtime projection

Playback and rendering code do not interpret heterogeneous persisted clip
coordinates directly. The shared
[`runtime-clip-projection.ts`](../../src/common/editor/runtime-clip-projection.ts)
resolves a project to absolute sample boundaries and, for video, the applicable
frame coordinates. Projected clips identify their coordinate domain as
`resolved-samples`.

The projection is the shield between document semantics and runtime consumers:

1. validators establish one authoritative persisted representation;
2. the projection resolves tempo, sequence, and anchor semantics once;
3. playback, preview, export, composition, navigation, transitions, and waveform
   code consume the resolved view;
4. runtime-derived sample positions are not written back as caches.

Persisting derived sample caches would create two authorities after tempo or
sequence changes. Where a format deliberately contains redundant evidence, a
mismatch is rejected instead of silently repaired.

The projection carries an internal version and an unforgeable runtime brand.
Consumers that require resolved coordinates should assert that boundary rather
than accept objects which merely resemble projected clips.

## Sequences and source timing

A sequence rate is rational and is distinct from the rate reported by a video
source. The same source may be edited into differently rated sequences. Drop
frame and start timecode affect display and interchange; they do not replace the
underlying frame index.

[`sequence-timing-model.ts`](../../src/common/editor/sequence-timing-model.ts)
derives the sequence view shared by rulers, readouts, and controllers.
[`sequence-timecode.ts`](../../src/common/editor/sequence-timecode.ts) owns
timecode parsing and formatting.

Source timing remains source authority:

- constant-frame-rate media maps through its exact rational rate;
- variable-frame-rate media maps through an immutable presentation-timestamp
  index;
- the final VFR frame has an explicit duration rather than an inferred open end;
- presentation timestamps and frame ordinals remain distinguishable.

The VFR index is an external, digest-bound binary asset, not a large table in
project JSON. Its canonical encoding, summary, and integrity checks are owned by
[`video-timing-asset.ts`](../../src/common/editor/video-timing-asset.ts) and
[`video-timing-asset-reference.ts`](../../src/common/editor/video-timing-asset-reference.ts).
Exact source-boundary lookup is exposed through
[`video-source-timing-view.ts`](../../src/common/editor/video-source-timing-view.ts).

Probed source characteristics preserve uncertainty. Unknown rotation, field
order, color, or rate facts remain `null`; validators and consumers must not
invent plausible defaults and then persist them as observations. The closed
probe record is defined by
[`video-source-characteristics.ts`](../../src/common/editor/video-source-characteristics.ts).

## Editing across domains

Quantization belongs to the operation, not to each affected clip. Two small
sample deltas rounded separately need not equal their combined frame delta, so
per-clip conversion can make a group edit non-associative.

The mixed-domain rules are:

- an operation touching video conforms once to a whole sequence-frame delta;
- video placement and extent change in frame space;
- linked audio endpoints are recomputed from the resolved video endpoints;
- linked audio may change by one sample at fractional rates to remain exactly
  aligned with the video presentation range;
- unlinked audio in that operation moves by the resolved absolute sample delta;
- audio-only operations retain sample resolution;
- slip edits change source coordinates without changing presentation placement.

The frame-canonical planners under
[`src/common/editor/`](../../src/common/editor/) implement trim, ripple, roll,
slide, slip, and rate-stretch semantics. In particular,
[`frame-canonical-trim-planning.ts`](../../src/common/editor/frame-canonical-trim-planning.ts)
shows the endpoint-based linked-audio rule. A new edit operation should reuse
these planners or state why its domain contract is different.

An A/V link represents a shared presentation anchor, not equality between two
stored coordinate records. Validation compares the resolved presentation
ranges.

## Folder content editing

Folder content commands resolve descendants from sequence `trackNodes`, never
from mounted or visible rows. Collapse is presentation state. The folder menu
and shortcut inventory expose explicit selection, split, gap-preserving delete,
and ripple cut/delete/clipboard insert commands without default bindings.
Selecting folder contents opts into pointer time selection on its overview.

The edit controller reuses the existing split, range, clipboard, frozen-track,
and product command paths. Scoped insertion maps clipboard lanes only within
the folder and prepares collision/split identities across every descendant
media track, including lanes receiving no pasted clips. A mismatch refuses
instead of creating tracks outside the subtree. Locked descendants and A/V
links crossing its boundary refuse before mutation. Each edit remains one
history transaction, with the normal product metadata preservation rules.
This is explicit folder targeting, not a persistent linked-track group.

## Tempo, warp, and retime

Tempo events and musical anchors use exact beats. Ordinary maps derive samples
from beat positions; `sampleLocked` maps are the explicit exception in which
event sample positions remain fixed. Tempo integration rounds once from the map
origin so edits do not accumulate segment-local errors.

Audio warp and video retime share the idea of an ordered breakpoint map but not
all behavior:

- audio warp is strictly forward and increasing;
- video retime can contain forward, reverse, and freeze regions;
- the current video curve also supports exact forward and reverse ramps;
- outer positions are ordered and bounded;
- authored maps are capped at 4,096 points;
- evaluation and inversion retain exact rational coordinates until a named
  output boundary requires rounding.

Audio rules are owned by
[`audio-warp-domain.ts`](../../src/common/editor/audio-warp-domain.ts). Video
curve validation and exact integration are owned by
[`video-retime-curve.ts`](../../src/common/editor/video-retime-curve.ts), with
runtime mapping and export cadence in their neighboring `video-retime-*`
modules. Do not make an audio map accept freeze or reverse merely because the
lower-level breakpoint evaluator can represent them.

The Soundscaper editor projects its audio warp maps onto Tracktion wave nodes.
The shared audio warp evaluator resolves tempo changes and marker boundaries
on the project sample clock. The node reads the original WAV in bounded
windows and a Rust resampler interpolates the source position for each output
sample. Playback and offline rendering use the same rate-changing warp map
and retain its phase when seeking or cropping the input range. Destructive
selection effects capture this warped signal before the track panner.

When a browser source is read on demand, Reverse opens a read-only WAVE view
through Tracktion's filesystem. Rust maps each requested window to the original
media and reverses the order of whole interleaved frames. Forward and reversed
clips share the backing source. The reversed view uses the full source length
to resolve trims and loop offsets, and playback and export can seek within it
without an intermediate reversed file.
Large generated MIDI sources can use the existing PCM repository on browsers
where temporary files are unavailable. The staged Edit releases those chunks
when it closes.

Linked clip speed uses the same reader with a linear source map. Independent
speed changes use Tracktion's Signalsmith stretch proxies. For upward pitch
with a higher project clock, the proxy resamples the selected source window
in bounded blocks before stretching. Its WAV retains the higher working
clock, up to 192 kHz, while the project keeps the original source.
Render pitch and speed can bake the matching pre-fader Tracktion signal in the
source's channel layout and keeps the clip gain, fades, and effects on the arrangement.

## Proxies and derived media

Video import publishes the original, its exact timing asset, and any extracted
playable PCM before starting disposable thumbnails and waveform analysis. The
import busy claim ends at that publication, so editing does not wait for the
filmstrip or preview-media activation. Original/timing persistence and audio
preparation overlap, and both paths settle before rollback can remove assets.
Timing publication returns its byte-verified index, which import leases before
the clip commit until preview activation takes over. Editing can use exact
frame boundaries while preview media is still loading.
Preview pixels and waveform peaks publish independently as they
become available, without adding history entries or replacing the decoder URL.
Background jobs belong to the active project lifetime and check each source's
content identity before publishing. Project changes, source removal or replacement,
and controller disposal fence late results; derivative failures never roll back
the committed import. Repeated capture failures stop the remaining filmstrip.
Filmstrip captures prefer the nearest container-reported keyframe to each
five-second grid point, keeping its actual source timestamp. Exact capture is
the fallback when that index is unavailable. Playback, edits, and presentation
effects continue to use their exact authored timing.

Standalone decoded-audio imports likewise commit playable PCM before waveform
analysis. Incremental PCM and compressed-audio streams build peaks during the
existing bounded decode pass, activate their chunk provider, and defer optional
peak-cache persistence until after the clip commit. These analysis jobs check
project generation and source content identity before publishing; failures do
not remove committed clips or add history entries.
Standalone analysis runs one job at a time; queued decoded imports retain source
metadata and read persisted PCM chunks instead of keeping whole decoded buffers.

Full-spectrum destructive Apply uses bounded PCM reads and a persistent worker
for admitted fixed-length effects, independently of selection size or memory
ceiling. Timeline ranges, exact selected clips and source-editor selections
share this path; source edits stream untouched prefix/suffix PCM into the new
source. Normalize, loudness normalization, DC removal and no-clipping Amplify
measure the complete selection before replaying it. Amplify's dialog default
likewise retains only the measured peak. Float32 stage boundaries, filter and
RNG history, channel linking and lookahead survive packet boundaries.

The worker prefetches at most one programme packet while the sink writes its
preceding output; detector reads stay serial with programme preparation. Each
sink write is acknowledged before another output packet can be delivered.
FIR EQ retains the offline FFT geometry and accumulation order. Click removal
uses its finite final-window rule; Auto Duck closes its detector at the exact
selection end before draining delayed programme audio. Offline Echo parameter
ranges stay independent of live ranges, and its complete delay history is
charged before allocation. DSP histories, packets and waveform peaks are
budgeted separately from duration.

Macros containing admitted causal effects and analysis/gain steps use the same
writer. Contiguous causal steps share one streaming pass; analysis barriers
stage bounded media, preserving the authored rack prefix and each Float32
stage. Intermediate media are removed before publication. Results and waveform
peaks are written incrementally and registered as playable chunk sources before
one atomic edit for all targets. Cancellation, stale ownership and failed writes
remove staged sources. Spectral selections, duration-changing effects, pitched
processing and macro racks without an admitted streaming adapter retain their
existing processing and memory admission paths. The reusable
`node --import tsx scripts/benchmark-streamed-selection-effects.mjs` probe
compares kernel throughput; its separate memory modes exclude browser rendering
and storage and must not be presented as application throughput measurements.

Electron admits up to 4 GiB of estimated peak effect memory by default. The
Advanced preferences page offers an effect memory limit in whole GiB, applied to
the next preparation, preview or effect/macro run and persisted across restarts.
Browser processing retains its 256 MiB allowance even when a desktop preference
is present. These admission limits do not reserve RAM or change individual DSP
or WebAssembly allocation constraints.

A proxy is an authenticated derivative, never a new timing authority. It is
bound to the exact original generation, content identity, and timing facts from
which it was made. Preview may use a conforming proxy, while export and delivery
remain original-authoritative.

Proxy timing must reproduce the original frame-boundary view. The proxy
container's audio is ignored; project audio remains the audio authority. The
relationship and conformance rules live in
[`video-proxy-relationship.ts`](../../src/common/editor/video-proxy-relationship.ts)
and
[`video-proxy-timing-conformance.ts`](../../src/common/editor/video-proxy-timing-conformance.ts).

Missing, stale, or nonconforming derived media produces an explicit unavailable
or fallback state. It must not silently change source mapping or export timing.

## Persistence and compatibility

Project schema validators own the exact wire representation. Runtime projection,
timecode labels, evaluated samples, decoder state, and viewport-dependent values
are derived and do not belong in project JSON.

Feature registration and preservation are governed by
[`project-feature-capabilities.ts`](../../src/common/editor/project-feature-capabilities.ts)
and the machine-readable
[`project-compatibility.json`](../../config/project-compatibility.json). A new
timing-bearing field must be registered with its owning feature so another
product can reject or preserve it deliberately rather than partially interpret
it.

Current-format validators reject ambiguous or contradictory timing data. They do
not guess a source rate, normalize an invalid authored boundary, or silently
pick one of two competing authorities.

## Verification

The focused executable specifications include:

- [`audio-editor-timeline-time.test.ts`](../../tests/audio-editor-timeline-time.test.ts)
  for rational conversion, tempo, rounding, and breakpoint behavior;
- [`audio-editor-runtime-clip-projection.test.ts`](../../tests/audio-editor-runtime-clip-projection.test.ts)
  for the resolved consumer boundary;
- [`audio-editor-video-timing-asset.test.ts`](../../tests/audio-editor-video-timing-asset.test.ts)
  for immutable VFR timing evidence;
- [`audio-editor-video-retime-curve.test.ts`](../../tests/audio-editor-video-retime-curve.test.ts)
  for exact curve semantics;
- [`audio-editor-video-proxy-timing-conformance.test.ts`](../../tests/audio-editor-video-proxy-timing-conformance.test.ts)
  for original/proxy boundary equivalence.

When changing a timing contract, test exact boundary equality, fractional rates,
non-default sample rates, negative-direction edits where supported, save/reopen,
and both preview and export consumers. A visually plausible result is not enough
if it creates a second authority or allows cumulative drift.
