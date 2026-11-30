# MIDI playback and instrument engines

MIDI tracks retain editable notes and channel events. Edits publish an immutable
`midi-generated-v1` source recipe rather than rendering a complete audio source.
Storage schema v2 admits this record type without changing the v1 stores or
discarding existing projects, history, or PCM. Archives materialize ordinary PCM
alongside the editable carrier so the archive retains its audio fallback.
Soundscaper's portable project save renders generated built-in sources with a
dry Tracktion Edit at the source clock, matching the audio used for clip
transforms. The archive writer consumes canonical PCM chunks alongside the
editable score. The browser streams them from WASM, and existing baked media
is copied from storage.

Dense scores use a bounded, versioned text carrier containing note tuples and
the original interchange events. The project and command graphs count that
carrier as one value. The MIDI reader separately bounds the encoded size and
structure, then validates decoded notes and events through the existing model.
Small inline scores and existing projects retain their original reader. A
runtime capability keeps documents holding compact scores read-only in older
builds, including scores held in alternate playlists or session snapshots.

The menu-opened Vamp analyzer can publish explicit duration-bearing note outputs
through the same MIDI import action. pYIN `notes` carries Hz; Chordino
`chordnotes` carries MIDI units. `vamp-analysis-midi.ts` validates these semantics
and preserves selection-relative sample timing and polyphony. Publication rechecks
the project revision, selected range and analyzer identity, then imports at the
selection's timeline start. It creates an ordinary MIDI source and one history
entry; cancellation or stale project authority publishes nothing. Pitch contours
and chromagrams cannot be interpreted as note sequences.

## Audio transcription choices

The supported paths reuse the existing Vamp host and local ONNX runtime. They
publish ordinary editable MIDI while retaining the selected audio. The distinction
between a chord estimate and performed notes matters: Chordino supplies a dictionary
voicing of the estimated harmony, which need not reproduce the original performance.

| Open-source tool or model | Method and useful output | Integration decision |
| --- | --- | --- |
| [pYIN](https://github.com/c4dm/pyin) | YIN pitch candidates and HMM note segmentation for monophonic sources; GPL-2.0-or-later. | Convert the installed Vamp plugin's duration-bearing `notes` output. |
| [Chordino](https://github.com/c4dm/nnls-chroma) | NNLS chroma, chord templates and HMM smoothing; estimated chord notes; GPL-2.0-or-later. | Convert its explicit `chordnotes` output, preserving simultaneous notes. |
| [aubio](https://github.com/aubio/aubio) | DSP pitch/onset analysis; `aubionotes` emits pitch, onset and duration; GPL-3.0-or-later. | A possible monophonic alternative, requiring another native adapter. |
| [Basic Pitch](https://github.com/spotify/basic-pitch) | Neural polyphonic note/onset/contour estimation, best with one instrument; Apache-2.0 repository and checkpoint. | Use the pinned ONNX graph with an owned discrete-note decoder through Advanced Local Processing. |
| [CREPE](https://github.com/marl/crepe) | Neural monophonic frequency and voicing confidence tracks. | Requires note segmentation in addition to a new model adapter; does not cover chords. |
| [Onsets and Frames](https://github.com/magenta/magenta/tree/main/magenta/models/onsets_frames_transcription) | Neural piano/drum transcription with velocity; upstream implementation is inactive. | A specialist option requiring a separately reviewed model and runtime. |
| [MT3](https://github.com/magenta/mt3) | Multi-instrument transcription through T5X. | Requires a new inference/export path and checkpoint review beyond the current ONNX adapter. |

These integration decisions concern runtime fit and output semantics, not a
comparative accuracy benchmark. Basic Pitch's upstream supports pitch bends;
Soundscaper's first decoder retains discrete notes and estimated velocities only.
Its publication, selection fences and GPU requirements are described in
[local assistance](local-assistance.md#catalog-and-availability).

## Scheduling and ownership

The existing chunk-stream scheduler requests 1,024-frame source windows, keeps
bounded lookahead, and sends PCM to its AudioWorklet. At 48 kHz each window has a
21.33 ms processing budget. Built-in oscillators, libADLMIDI and FluidSynth run on
a dedicated Worker. Native instruments run in the existing isolated desktop
host; MIDI event sorting and seek preparation run on a Worker too. No synth DSP
runs on the input/UI thread.

This follows the usual real-time model: deliver MIDI events at sample offsets
within audio processing blocks, as in
[VST3 ProcessData](https://steinbergmedia.github.io/vst3_doc/vstinterfaces/structSteinberg_1_1Vst_1_1ProcessData.html),
and request PCM from the synth as needed, as in
[FluidSynth's rendering API](https://www.fluidsynth.org/api/group__audio__rendering.html).

Source activation and timeline waveform requests do not trigger a full MIDI
render. The piano roll remains the editable note representation. Explicit audio
processing and exports can still request complete PCM through the source reader.

The store-local PCM cache is bounded to 32 MiB and uses immutable source tokens.
Callers receive copies, so transfer or mutation cannot damage cached samples.
Idle rendering instances retire after 250 ms without a read; cached PCM remains
available. Source deletion and store shutdown retire their renderers and caches.

## Seeking, loops and delivery

Live streams carry their source start frame to the reader. A cold seek restores
program/bank/controller ordering, sustain/sostenuto state and sounding keys,
then starts processing at that origin. It does not synthesize the entire past
of the clip. Chased voices restart their envelopes and phase, and previous
effect tails are not reconstructed. Loops reuse caches with the same origin.
Each sounding key retains the bank and program latched at its onset. After
restarting those voices, chase restores the current channel program and pending
bank selectors for subsequent notes.

MIDI and Allegro delivery refuse trims beginning inside a released
sostenuto-held voice, earlier clip boundaries that cut those held tails,
and reversed ranges containing them.
Sending the saved pedal before a reconstructed Note On would lose the capture.
Audio export and native project saving preserve the authored result.

Cache keys include the origin. Export readers and derived audio sources always
use continuous synthesis from frame zero. Consequently a live chased attack can
never replace canonical export samples. Deterministic built-in oscillator windows
retain absolute source phase and can be evaluated independently at any offset.

Built-in oscillators apply sustain and sostenuto, RPN 0 pitch bend sensitivity,
channel pan, and Mono/Poly mode in the same independent source windows. Mono mode
uses the most recently pressed sounding key on each channel and destination. A
new recipe with noncentral channel pan publishes stereo PCM; recipes without it
retain mono PCM. Persisted recipes retain their declared channel count when read,
including older mono recipes, until a MIDI edit republishes their source.

For the built-in oscillators in Tracktion, each MIDI channel applies its
volume, expression, and stereo pan before the clip combines its channels.
The engine holds each setting until the next controller event on the source
clock. An input crop retains the setting at its first sample. The clip and
track effects receive the resulting channel mix.

Tracktion's built-in oscillators apply pitch wheel and RPN 0 sensitivity on
each channel's source clock. Changing the range also bends notes that are
already held. The clipped Edit carries the bend in effect at its start and
the later steps, so seeking, looping, and WAV rendering use the same range.

MIDI import resolves a file's tempo and meter into source frames. The Tracktion
Edit maps those frames at the clip's destination using the project clock.
Moving or trimming a clip at its source rate preserves note spacing while the
project's tempo and meter continue to drive the timeline and metronome.
Source conductor events, markers and release velocities stay in the saved
Soundscaper score for MIDI delivery.

System Exclusive device setup also stays in the saved score for MIDI delivery.
Tracktion’s built-in oscillator renders the score’s notes and channel controls.

Tracktion plays linear speed and beat-duration changes by placing the MIDI
notes and controller steps in the resolved clip duration. The built-in clip
oscillator applies independent pitch in semitones or follows the source rate
when the editor links pitch and tempo. Ordinary varispeed playback scales the
same clip clock again. The temporary Edit seeks and renders with the same
timing and pitch while MIDI file delivery retains the authored note pitches.

The regular editor stages reversed, warped, and looping MIDI as Tracktion wave
clips. For generated built-in instruments, a detached Tracktion Edit renders
the score continuously at its source rate. The wave clip can then seek through
the resulting audio, including its attacks, releases and controller changes,
before the clip and mixer stages. The source stays in bounded memory or in a
temporary seekable file. The desktop's temporary source file has separate
ownership from the streamed mix file. Previously baked sources retain their
stored PCM, and FluidSynth and libADLMIDI supply their own generated audio.
The project continues to own the instrument and editable MIDI data.
On tracks with both wave and inline MIDI clips, the inline oscillators live
on their own clips and the track receives both signals.

The Soundscaper transport uses the Tracktion Edit for timeline playback and
preview. Cancelling staging releases any temporary source files.

The Tracktion playback Edit uses the authored score's sounding note lengths
for sustain, sostenuto, and All Notes Off or Omni mode releases. A cold seek
can restart a pedal-held voice after its key release and honor pedal-up on
the source clock. All Sound Off goes to the affected channel's oscillator at its
authored sample. The piano roll and Soundscaper project retain the original
key lengths and controller events.

Mono and Poly mode changes use the same per-channel held-key rules. The
temporary Edit plays the latest sounding key during a Mono interval, resumes
an earlier key if it is still held, and restores overlapping voices in Poly
mode. At a Mono handoff, the preceding Tracktion voice stops at the cut sample
and a resumed key starts its native envelope. A key that remains audible across
a mode change keeps one continuous note in the Edit.

New MIDI tracks own one channel. Standalone and session imports split
multichannel material and carry each lane's channel events and device setup.
Moving a single-channel clip to another MIDI track updates its channel and
publishes the corresponding source in the same edit. Older multichannel
projects retain their authored events and playback.

Imported MIDI ports retain separate controller namespaces for every instrument
engine. Tracktion’s built-in instruments give each note-bearing port and
channel its own oscillator and sum them before the clip rack. Library and
native instruments use one isolated synth per note-bearing destination and sum
their output. Native event preparation stays on the worker,
including destination separation and seek state. The MIDI export channel map
rewrites the projected note and channel messages in the file. The project and
its sources keep their authored routing.

## Engines and opt-in routes

The Instrument menu below **Effects** on MIDI tracks offers four basic
oscillators plus libADLMIDI and FluidSynth. Open **Window → Piano roll (beta)**
to edit notes and their velocities. The two libraries use small
original reference banks: FM operator patches and a generated harmonic SoundFont.
They are useful for comparing synthesis cost; they are not sampled acoustic GM
libraries. libADLMIDI uses its Nuked slim build without embedded game banks.
FluidSynth uses the build without libsndfile, with chorus and reverb disabled;
ordinary track effects remain available.

Selected-note auditions retain the note's MIDI channel and the program and
controller setup at its onset, including its port destination. They use the
requested pitch even while a piano-roll pitch edit is still publishing.
Built-in piano-roll voices run on Tracktion's clip-owned 4OSC path at the
listening context's sample rate. The desktop reuses a document-owned audition
peer, and the browser runs the audition in its existing Tracktion worker.
Each note renders from a detached Edit and plays through the listening output
alongside the timeline.

Desktop packages also include Surge XT 1.3.4 and Dexed 1.1.0 as VST3 instruments.
They appear in the same Instrument selector and its **Instrument settings** entry,
only for MIDI tracks. Instruments never appear in the effects manager. Surge XT
supplies wavetable and other synthesis types; Dexed supplies six-operator FM.
Instrument settings retain their editor for the selected track and instrument;
changing that owner closes the previous editor while preserving its saved MIDI state.
Authenticated app-provided plug-ins are discovered and enabled automatically;
explicit disabling and quarantine remain effective across application updates.
External instruments still require scanning and allowance in preferences.

The professional-native producer builds both pinned complete preferred-source
archives on each maintained desktop target. It builds only the instrument VST3
targets, disables automatic user-directory installation and omits Surge's FX
plug-in and standalone application. Windows ARM64 omits Surge's LuaJIT formula
oscillator; the other targets retain Lua. The recipe retains MTS support.
Surge's factory patches, skins, tuning files and wavetables have a separate
bounded, digest-authenticated resource inventory. They stay outside the VST3
bundle so each instance's authenticated bundle snapshot remains small. The
isolated peer receives one read-only factory-directory grant through a fixed
UTF-8 hex argument and sets the private `SURGE_DATA_HOME` before loading the
instrument. No renderer path or generic environment-setting API is exposed.
Framescaper packages retain only the shared effect host and JUCE effects.

The optional `node scripts/provision-midi-synths.mjs --native` Linux experiment
provisioner remains available for comparison with upstream distributions. The
installer producer builds Dexed's preferred source instead of redistributing
its upstream Linux binary, which requires GLIBC 2.43.

## Reproduce measurements and audit inputs

```sh
node --import tsx scripts/performance/midi-realtime.ts
node scripts/audit-midi-synths.mjs
node scripts/provision-midi-synths.mjs --sources
```

The worker benchmark reports first-block, sustained block, cache-read, canonical
seek, live seek and main-thread event-loop timings. It exercises actual WASM
engines at 1/32/128 requested voices. Run it without competing builds to compare
results. Keep reports in ignored `private/`; they are local observations.

`scripts/performance/native-midi/` builds a benchmark against the production
professional host adapter and its pinned native SDK inputs. Its executable takes
an output JSON filename and absolute VST3 bundle paths. It reports the actual bus
topology, host latency and processing time for 128/256/1,024-frame blocks. Native
default patches can have voice limits; requested notes are not proof that every
voice remains sounding. `SOUNDSCAPER_SURGE_WAVETABLE_BENCH=1` selects Surge's first
oscillator wavetable type for a dedicated run. This measures host/DSP cost, not
the complete packaged application's device/output latency.

`config/midi-synth-runtime.json` binds runtime bytes, preferred source archives,
selected profiles and license texts. Vite exposes FluidSynth's upstream Module
and extracts its embedded WASM unchanged into a separate asset, preserving
ordinary chunk limits and CSP. No runtime evaluator or remote script loader is
introduced. Source archives retain upstream rebuild instructions; exact
byte-for-byte local reproduction of upstream prebuilt WASM is not claimed.
