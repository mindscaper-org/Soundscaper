# Production rendering architecture

Production rendering turns persisted editorial intent into the same audible and
visible result in live playback, preview, offline export, stems, and derived
media. It is built around shared semantic resolvers rather than renderer-specific
project state.

## Shared authored vocabulary

Automation lanes, video keyframes, and transition curves share `hold`, `linear`,
`eased`, and Bézier interpolation. `hold` serves discontinuous and discrete
values; Bézier segments carry explicit handles.

Authored positions are exact clip- or lane-relative rationals in their declared
domain. Normalized `[0, 1]` time, evaluated sample positions, renderer matrices,
and filter expressions are derived values and are not persisted as substitutes.

[`interpolation-curve.ts`](../../src/common/editor/interpolation-curve.ts) owns
the wire vocabulary and validation. Exact evaluation and inversion live in
[`interpolation-curve-math.ts`](../../src/common/editor/interpolation-curve-math.ts).
An evaluator produces a semantic value; a downstream scheduler or renderer owns
the named rounding policy needed by its output boundary.

Parameters use stable addresses, not array positions or display labels. An
address identifies the owning track, mixer node or edge, effect instance, and
optional compound element. Its canonical collision-free key survives effect
reordering and reload. The address contract is defined in
[`parameter-address.ts`](../../src/common/editor/parameter-address.ts).

Parameter limits, taper, step size, automation tolerance, and scheduling support
come from [`effect-parameter-descriptors.ts`](../../src/common/editor/effect-parameter-descriptors.ts)
and [`scheduled-parameter-registry.ts`](../../src/common/editor/engine/scheduled-parameter-registry.ts),
not duplicated facts in an automation editor or video inspector.

## Audio automation

On the Tracktion branch, Soundscaper stores mixer and master gain and pan
automation in the volume and pan plugins in each native Edit. The editor
addresses points by project sample frame or musical beat. Conversion resolves
beats through the tempo map. Held gain within Tracktion's fader range and
held or linear pan can use Tracktion's built-in automation curves. A strip
with a linear amplitude ramp, eased curve, Bézier curve or gain outside the
fader range uses the Rust extension in the same plugin. The extension
interpolates the prepared points against Tracktion's render clock in playback
and export. Temporary fader previews blend back into the current curve.
The fader also applies discrete track, bus and master mute at the authored
sample. Pre-fader sends and detector taps keep receiving their input while
the mute lane closes the post-fader signal. Independent send, sidechain and
assignment gain envelopes use the same Rust interpolation in Tracktion's
routing gain nodes. Assignment gain follows the send taps, and the master
output gain follows the master fader.
The existing mixer controls audition an armed connection on its Tracktion
routing node. Temporary levels belong to the active Edit's playback graph.
Releasing or canceling the override blends back into the running envelope.
Offline renders and saved Edits use the authored levels.
Tracktion's ripple and insert paste operations move its built-in automation in
the same undo transaction as the clip edit. The shared editor projects its
authored curves again when a timeline edit changes their timing. The same Edit
representation runs in the desktop peer and browser WASM core.

Whole-track duplication uses Tracktion's track clipboard within the Edit. It
remaps track, clip and effect identities, carries the mixer and automation
state, and references the same project media. Insertion, naming, and deferred
track ordering share one undo transaction. Tracktion serializes the explicit
parameter values alongside live automation without adding a history entry
during export or save.

On the Tracktion branch, the full-mix render processes tracks with their output
set to None so their sidechain and send signals remain available. The render
graph routes their direct audio to a sink, matching live playback.
The Mixer changes Tracktion track outputs and configures a built-in compressor
with an optional detector track. Routes use native Edit state and support undo
and redo. The session checks the proposed connection against output, sidechain,
submix, and auxiliary dependencies before creating it.

The shared Export Audio dialog uses Tracktion for supported offline mixes,
including four-channel and 5.1 mixes with explicit channel routing. Each export
stages an Edit isolated from the live playback session. Desktop uploads the
input archive in bounded chunks, and the browser worker reads its archive by
range. Both use the same archive staging code as playback. The renderer
returns project-rate float PCM with the
planned pre-roll and preserves the programme channels for encoding. Soundscaper
discards the pre-roll before applying the selected output channel mapping,
encoding, metadata, conformance, and publication. Ordinary long desktop mixes
render one float WAV in scratch storage. The editor reads it in bounded ranges
and feeds the existing streaming
encoder after trimming pre-roll. The render file belongs to the exporting
document and is removed on completion, cancellation, or document replacement.
For effect tails, Tracktion trims clip input at the delivery boundary in the
isolated Edit, retaining authored fades and stretch spans. Effects and
automation keep processing through the planned tail.
Loop deliveries also isolate clip input at In. The encoder folds the rendered
tail back into the loop before resampling or quantization. Browser renders
beyond the buffered PCM limit and unsupported project projections use the
shared renderer.

Individual track stems use the isolated delivery graph with a neutral master.
Tracktion connects its groups and auxiliary sends, and maps zero-gain output
assignments to disconnected Tracktion outputs while retaining their sends.
Converted mono and stereo strips use Soundscaper's equal-power panning in
Tracktion's volume and pan plugin, including native fader automation.
The shared delivery pipeline encodes and publishes each stem in the archive.

Cue buses in the Routing Graph use Tracktion auxiliary returns with their
own rack, fader, and automation. Playback and mix export connect the logical
Main output to the device or render sink. Cues that feed Main pass through
their authored routes. Secondary logical outputs stay isolated from that mix.
Direct assignments from tracks and buses to Main use a Tracktion auxiliary
return after the master effects, fader, and output assignment. The device and
render sink receive the sum even when the master output assignment is disabled.

When a track or mixer bus feeds other buses or the master, its first post-fader
assignment uses a direct Tracktion output. Additional assignments and pre-fader
taps use Tracktion auxiliary sends with the connection's own level and
automation. Each destination sums its direct and auxiliary inputs before
effects and fader processing. The master input uses a shared auxiliary return
into Tracktion's master graph.

When Master has independent pre-fader, parallel, bus, or detector routes, it
uses a Tracktion mixer track and the device master runs at unity. Its effects
feed the pre-fader taps, and its fader and mute control the post-fader taps.

For explicit mono and stereo channel maps, the Rust routing processor selects
each destination channel before summing the connection into its bus. The same
mapping runs on direct outputs, sends, and Master output, preserving authored
silence and the stereo pan of a mono strip.
Tracktion also selects individual channels on wider routes and uses the Rust
fader's gain and mute across the full signal. On stereo outputs, a 5.1 mix
follows Soundscaper's monitor fold-down, including its center and surround
levels. The LFE channel stays in the full-width export.
Empty maps carry the signal's channel count through assignments and sends.
Tracktion mixes inputs to the receiving bus's widest signal before summing.
Its channel remapper follows the shared graph's speaker placement. A stereo
strip folds quad or 5.1 before its panner, after the pre-fader taps.
[Web Audio channel mixing](https://www.w3.org/TR/webaudio-1.0/#channel-up-mixing-and-down-mixing)

Main uses discrete channel selection for playback and speaker mixing for
delivery when its incoming signal is wider than stereo or its output is
surround. An implicit stereo route to mono Main keeps its stereo pair for
monitoring and folds to mono for delivery. Tracktion remaps the signal at the
rack insert that changes channel count. Delay uses speaker mixing. Standard filters and stereo native plug-ins
use discrete channels. A Gate detects all incoming programme channels before
selecting the rack's output channels. Pre-fader sends and fader panning use the
resulting rack output.

Recording against a Tracktion Edit uses the recorder's audio context for backing
playback. Tracktion renders at the context's sample rate and keeps clip and
transport positions on the project clock. It primes its output queue and reports
graph latency in context frames before the recorder confirms its start.
The output worklet releases its first sample at the confirmed playback frame,
and the capture worklet starts at the audible frame after graph latency. Pause
and resume repeat that confirmation on the same clock.

The Gate uses a Rust envelope processor in a Tracktion built-in plug-in on
desktop and WASM. Tracktion auxiliary sends carry each key signal from its
authored fader tap, apply its channel map and automated level, and sum the
signals in one inaudible return. The detector uses the peak across that return
to drive one envelope for the entire programme. Both signals can carry up to
32 channels during playback, full mixes, and track stems. Older Tracktion
Edits retain their stereo programme layout.

Track, bus, and master rack filters use the Tracktion LowPass plug-in with a
Rust extension for Soundscaper's first-order and cascaded low-pass and high-pass
responses, notch and shelf responses, and resonant low-pass and high-pass.
The filter keeps independent histories for up to 32 channels and computes one
set of coefficients per cutoff and Q value on the render clock. Resonant cutoff
and Q lanes use the prepared Soundscaper envelope points in playback and export.
The existing effect dialog sends Touch previews
to the playing filter instance. The processor blends temporary cutoff and Q
values into the authored lane and returns to the current lane value on cancel
or release. Temporary values stay out of the saved Edit and offline renders.

Bitcrusher inserts in clips, tracks, buses, and Master use a Tracktion plug-in
with a Rust processor. It preserves the saved quantizer depth, fractional
decimation, reconstruction, dither, and wet mix on up to 32 discrete channels.
The hold phase and seeded dither persist across blocks and start at the
requested render interval after Tracktion warms the graph. Play and seek
commands restart the processor at the new position.

Tremolo uses a Rust oscillator in the Tracktion clip, track, bus, and Master
racks. It shares one gain across the channels and accounts for elapsed
playback when a clip enters the graph. A frequency, depth, or waveform edit
keeps the running phase when the projected Edit's graph stays in place. A
phase edit starts the oscillator from the new setting.

Audacity Echo uses Tracktion's Delay buffers with a floored sample offset and
an additive wet level. The existing live ranges bound delay and decay. A
decay edit with the same graph keeps the accumulated repeats in the buffer.
Tracktion invalidates the history on explicit playback seeks and restarts.

Parametric EQ uses the existing matched-section processor as a Tracktion
insert in clip, track, bus, and Master racks. Each instance owns its filter
histories and processes the Tracktion buffer in place for up to 32 channels.
The editor sends rack changes and band audition to the active insert.
Parameter changes retain the filter histories. Changes to band topology
crossfade between cascades. The editor reads input and output spectra from
the insert when the EQ dialog is open. Native and WASM playback share the
processor with the standalone EQ runtime used for selection processing.

Individual clip deliveries stage selected sample-anchored and supported
beat-anchored audio with its detector inputs in a separate Edit. The projection
preserves clip delivery's neutral master and ignores mixer mute and solo,
including on detector strips.

Converted clip racks run as Tracktion clip plug-ins. Clip gain and the
effective fade windows feed the rack, so filter releases and feedback
repeats continue after the clip's input ends. The clip graph schedules
the authored rack's bounded tail. Normal playback includes that tail
even on the last clip, and the delivery planner controls whether an
export includes it. The clip's Invert switch and Invert rack inserts use
the Tracktion Volume and Pan plug-in's polarity control. Converted effects
that process each input channel independently preserve the incoming channel
count before the mixer applies panning.

The clip gain tool supplies a clip-local linear envelope to a Tracktion gain
node upstream of the rack. The node uses the same Rust interpolation as
routing gain. Front trims and splits preserve the envelope clock through the
clip offset, including when Cut Preview moves the surviving fragments.
Varispeed scales the point times with the rest of the clip.

The shared partial-overlap resolver supplies Tracktion with the effective clip
fade windows for playback and renders. Contained clips sum at their authored
levels. Tracktion's fade node evaluates linear and constant-power gains, and a
Rust extension to that node applies the authored sine exponents for other
shapes. Stored windows retain the original timing when two edges intersect or
when a detached render trims a clip at its input boundary.

Timeline markers, regions, and label tracks are represented by Tracktion's
marker clips. Chapter export uses the existing document ranges to request
Tracktion renders and keeps the archive's chapter names and metadata.

Mastering sequence delivery renders each distinct source range through
Tracktion for supported projects. The delivery assembler reuses those samples
for repeated regions and places them at the authored offsets and gaps.

Converted Soundscaper feedback delays use Tracktion's built-in Delay buffer
with sample-rounded offsets, linear wet and dry gains, and the stored
feedback ratio. Clip and mixer racks support up to 32 independent feedback
buffers on desktop and WASM. The plug-in allocates its buffers during
initialisation and uses speaker placement when the rack changes width.

The shared editor uses the automation model below.

Each lane declares one timebase: `absolute-samples` stores nonnegative project
sample frames, while `musical-beats` stores nonnegative reduced rational
quarter-note beats from the tempo-map origin.

Tempo edits reflow musical lanes and do not move absolute-sample lanes. A lane
does not mix timebases or cache tempo-derived sample positions. The current lane
record, bounds, and contextual validation live in
[`automation-lane-v21.ts`](../../src/common/editor/automation-lane-v21.ts) and
[`automation-lane-timebase-v21.ts`](../../src/common/editor/automation-lane-timebase-v21.ts).

A lane has stable lane and point IDs, strictly increasing positions, and one
fewer segment than points. Persisted lanes are bounded to 4,096 points. When
gesture capture exceeds the useful density,
[`automation-lane-thinning-v21.ts`](../../src/common/editor/automation-lane-thinning-v21.ts)
applies deterministic adaptive thinning while preserving endpoints,
discontinuities, mode boundaries, and significant extrema.

At most one lane owns a canonical parameter address. If no lane exists, the
target's static value is authoritative. Lane values are validated against the
registered parameter descriptor; discrete parameters use hold semantics, and
latency-changing parameters are not automatable.

Automation write modes (`read`, `trim`, `touch`, `latch`, and `write`) are
session state, not project state. A cancelled or stale gesture restores the last
committed curve. Scheduling resolves authored lane time through the shared time
model and is owned by
[`automation-lane-scheduler-v21.ts`](../../src/common/editor/engine/automation-lane-scheduler-v21.ts).

During Tracktion playback, the same gesture controller follows Tracktion's
transport position. Gain and pan gestures publish temporary targets to the
native fader, where Tracktion smooths them. Escape and gesture retirement clear
the targets so the authored curve continues at the current playhead. The
temporary values stay outside the Edit file, revision, and undo history.

## Mixer graph and latency compensation

The mixer is an explicit graph. Nodes and edges describe track assignment,
sends, sidechains, pre/post-fader placement, channel mapping, buses, VCA
relationships, and output roles. There is no parallel hidden routing model.

[`mixer-graph-v21.ts`](../../src/common/editor/mixer-graph-v21.ts) owns the
closed graph record and structural validation. Dangling references, illegal
roles, and cycles reject; they are not repaired on load. Summation and graph
traversal are deterministic.

Arrangement folders and mixer buses have distinct authority. A folder owns
arrangement identity; its owned bus carries mix state. Reconciliation is atomic
and is implemented by
[`folder-mixer-graph-v21.ts`](../../src/common/editor/folder-mixer-graph-v21.ts).
Code should not infer a second bus hierarchy from track nesting.

Tracktion playback and delivery use the authored group assignments for
nested folders. The temporary Scape snapshot carries the resolved leaf mute
and solo states while retaining group gains, routes, and detector taps.
Tracktion closes the post-fader gate for inherited mute, keeping pre-fader
audio available and preventing leaf automation or gain previews from
reopening it. Individual clip and stem renders preserve their isolated
programme override while retaining the detector gates in their snapshot.

Tracktion represents VCA membership as a gain multiplier on every addressed
fader. Overlapping memberships multiply and a muted VCA closes the affected
post-fader paths while their pre-fader sends and detectors remain live. The
fader applies the multiplier to its static level, gain automation, and gain
previews. A neutral-master delivery omits the master's VCA
memberships and retains those on its tracks and buses.

Plugin delay compensation (PDC) is derived runtime state. It depends on the
validated graph, active effect latencies, and sample rate and is never persisted
in the project. The graph-owned compiler in
[`project-path-pdc-plan-v21.ts`](../../src/common/editor/engine/project-path-pdc-plan-v21.ts)
plans compensation for live playback, monitoring, offline rendering, automation,
sends, sidechains, stems, and freeze boundaries.

Each merge aligns its participating paths. Flat project-wide or track-local
latency maxima are not equivalent and must not be introduced as alternate
rules. Inactive racks and sidechains still follow the planner's explicit
audibility semantics rather than ad hoc caller logic.

## Clip effects

Audio clips may own an optional `effects` rack and `effectsActive` bypass flag.
Clip properties exposes it in a disclosure that starts collapsed. Clip gain,
fades and envelopes feed the clip rack, then its output feeds the track insert
rack. Playback and offline rendering use the same clip inputs, including loop
repeats, warp segments and streamed sources. All source paths compensate to the
longest mounted clip-rack latency before entering mixer compensation; effect
tails include the clip and downstream insert path. Dry processing and mixes
with effects disabled bypass clip racks. Parallel stack execution falls back to
the conventional graph while an active clip rack is present.

Clip Auto Duck reads its detector before final mix compensation. Its input and
detector align after resolving upstream clip-rack dependencies; processed detector
tracks contribute their latency before the final common clip delay is chosen.

Scape retains clip rack state and declares the separate audio-clip-effects
capability so earlier readers can report the unsupported processing. AUP4
export reports the omitted clip racks.

## Track freeze

Audio freeze is a reversible relationship between an editable track and managed
derived audio. It is not a destructive replacement and the rendered bytes do
not live in project JSON.

The freeze capture point is after the track insert rack and before strip
controls and downstream routing. Fader, pan, strip automation, sends, buses, and
master processing therefore remain live. The graph and PDC plan used for normal
rendering also define the freeze capture; freeze does not maintain a second
render graph.

The Tracktion editor captures supported racks in a detached Edit with unity
track gain and the track's own channel layout. Playback and delivery stage the
verified frozen source through the same Tracktion path as arrangement media.
Racks that still use Soundscaper's compatibility renderer are captured there.

Freeze retains the track's declared channel width. A rack that expands a mono
source to stereo must first be rendered to a matching-width track; Freeze
refuses that capture instead of folding its image to mono. Bypassed widening
effects and already matching stereo tracks remain eligible.

A freeze record binds the derived body to the track, rack, automation, and other
input digests required to establish freshness. If any authority changes, the
freeze becomes stale and the canonical live track is used. Stale derived audio
must never continue sounding silently.

The persisted relationship is defined in
[`audio-track-freeze-v21.ts`](../../src/common/editor/audio-track-freeze-v21.ts);
its coordinator, lifecycle, and runtime are the neighboring `*freeze*` modules.

Refresh publishes a complete replacement atomically. Unfreeze removes the
relationship while retaining the editable state. Commit turns rendered media
into canonical project media through an undoable edit; history-aware storage
keeps referenced derived bodies alive for as long as an undo entry needs them.

## MIDI pitch control

Automatic pitch correction's optional `params.controlTrackId` names an editable MIDI track by
stable ID. The default empty ID retains key/scale correction. Control pitches
come from keyed notes projected through MIDI clip timing, including trim,
stretch, reversal, musical anchors and loops; instrument audio, mute and solo
do not affect those pitches. Chords choose the nearest active absolute pitch,
ties prefer the lower note, and rests leave pitch unchanged. Correction stays
within the pinned StaffPad ABI's one-octave range.

Selection preview/application and realtime/offline racks share that projection.
Rack schedules use the audio-context frame clock with upstream PDC and the
detector's analysis delay; successive loop windows retain their own timing.
Subset renders preserve MIDI control media with a silent assignment. Missing
or non-MIDI control tracks are refused instead of silently switching to a scale.

## Reviewed audio effects

Reviewed effect packages execute only from the release-pinned catalog. Packages
are pure WASM with a bounded host ABI; there is no arbitrary package URL,
JavaScript payload, or per-user trust override.

Offline processing runs in a dedicated worker. Realtime execution requires a
separate realtime approval and uses the static first-party AudioWorklet host.
Hash verification, manifest validation, resource limits, revocation, and the
catalog are implemented under
[`reviewed-effects/`](../../src/common/editor/reviewed-effects/).

The authoritative policy surfaces are
[`production-security-matrix.json`](../../config/production-security-matrix.json)
and
[`production-licensing-matrix.json`](../../config/production-licensing-matrix.json).
New effect execution paths must update and satisfy those policies rather than
adding an unregistered host.

## Renderer-neutral video composition

Persisted video composition describes editorial intent: crop, transform,
opacity, blend mode, and compositing order. It does not contain a WebGL matrix,
FFmpeg filter graph, viewport rectangle, decoded dimensions, or backend feature
flag.

[`video-keyframe-render-state-provider.ts`](../../src/common/editor/video-keyframe-render-state-provider.ts)
evaluates authored keyframes into composition and effect state.
[`video-transition-resolution.ts`](../../src/common/editor/video-transition-resolution.ts)
resolves transition geometry and weights.
[`video-render-description.ts`](../../src/common/editor/video-render-description.ts)
combines the already evaluated composition with source display facts, sequence
canvas facts, and supplied transition opacity into a serializable operation for
a static interval. Evaluated effect state remains alongside the description for
the effect stage. Live preview and offline export consume the same resolved
state. A backend may lower or rasterize it, but must not independently
reinterpret its semantics.

The shared operation order is:

1. reconcile source orientation, display aperture, and pixel aspect;
2. apply the sequence's contain fit;
3. apply effects in their declared order;
4. crop;
5. transform around the authored anchor;
6. apply clip and transition opacity;
7. composite in painter order using the shared blend formula.

Blend names denote shared formulas, not whatever similarly named mode a backend
happens to expose. Unsupported operations are surfaced or refused. Silently
omitting an effect, color operation, transition, or blend mode is invalid.

## Video keyframes and transitions

Video keyframes address stable composition or effect parameters and use exact
nonnegative clip-relative rational positions. Numeric properties may use the
shared interpolation shapes; discrete properties use hold. Keyframe state never
persists normalized time or renderer state.

Trim, split, slip, slide, rate stretch, clipboard, history, and save/reopen must
preserve the authored relationship or reject an operation that cannot. The
current owners include [`video-keyframe-state.ts`](../../src/common/editor/video-keyframe-state.ts),
[`video-keyframe-time-domain.ts`](../../src/common/editor/video-keyframe-time-domain.ts),
and the neighboring `video-keyframe-*` modules.

Transitions are explicit track-owned objects. A transition names its exact clip
pair, duration, alignment, type, and curve. It is not inferred merely because
two clips overlap. Definitions and registered implementations live in
[`video-transition-v1.ts`](../../src/common/editor/video-transition-v1.ts),
[`video-transition-registry.ts`](../../src/common/editor/video-transition-registry.ts),
and
[`video-transition-resolution.ts`](../../src/common/editor/video-transition-resolution.ts).

Unknown registered-state types remain preservable but unavailable and read-only;
they are not converted silently to a dissolve. Preview, export, and nested
composition consume the same transition resolver.

## Color, motion, and captions

Video color interpretation, authored corrections, motion operations, and caption
tracks are persisted editorial state only where their current schemas say so.
Analysis results and runtime diagnostics are separate, digest-bound derived or
session assets.

Current owners include
[`video-color-management-v27.ts`](../../src/common/editor/video-color-management-v27.ts),
[`video-motion-model-v27.ts`](../../src/common/editor/video-motion-model-v27.ts),
and [`video-caption-track-v27.ts`](../../src/common/editor/video-caption-track-v27.ts),
with their adjacent analysis, processing, LUT, interchange, and burn-in modules.

Fallbacks must be deterministic and visible. Caption sidecar exchange preserves
timing and authored metadata supported by the interchange contract; burn-in is
a render choice, not a replacement for the caption track.

## Capability and compatibility boundaries

Not every product authors every production feature. The machine-readable truth
is [`production-capabilities.json`](../../config/production-capabilities.json),
with feature identities and ownership predicates in
[`project-feature-capabilities.ts`](../../src/common/editor/project-feature-capabilities.ts).
Both current product profiles advertise audio automation and the mixer graph.
Soundscaper additionally advertises audio-track freeze, while Framescaper
advertises the video composition, keyframe, transition, color, motion, and
caption surfaces.

A capability controls authoring and execution, not whether unknown state may be
discarded. The compatibility rules in
[`project-compatibility.json`](../../config/project-compatibility.json) decide
whether a product can edit, preserve opaquely, or must refuse a project.

New document state requires a stable feature identity, owned-state predicate,
capability entry, compatibility rule, validator, command path, preservation
coverage, and consumer. Partial registration creates silent-loss paths and is
not an acceptable intermediate architecture.

## Verification

[`quality-budgets.json`](../../config/quality-budgets.json) owns production
parity thresholds. The principal executable specifications cover the shared
[`production parity workload`](../../tests/audio-editor-m4-production-parity-workload.test.ts),
[`automation scheduling`](../../tests/audio-editor-automation-lane-scheduler-v21.test.ts),
[`mixer graphs`](../../tests/audio-editor-mixer-graph-v21.test.ts),
[`per-path PDC`](../../tests/audio-editor-project-pdc-path-plan-v21.test.ts),
[`freeze`](../../tests/audio-editor-audio-track-freeze-v21.test.ts),
[`render descriptions`](../../tests/audio-editor-video-render-description.test.ts),
and [`keyframe preservation`](../../tests/audio-editor-video-keyframe-edit-preservation.test.ts).

A production change should be checked across every consumer of its semantic
resolver. Preview/export agreement, exact PDC, stale-derived-media behavior,
save/reopen, history, and unsupported-operation refusal are architectural
requirements, not optional integration polish.
