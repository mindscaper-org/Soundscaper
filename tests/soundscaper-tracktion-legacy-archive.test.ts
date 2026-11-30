/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { legacySoundscaperArchive } from '../native/soundscaper-tracktion/tests/legacy_project_fixture.ts';
import { stemProject } from '../src/common/editor/controller/export/temporary-export.ts';
import { withClipLoop } from '../src/common/editor/audio-clip-loop.ts';
import { createMidiClip, createMidiTrack } from '../src/common/editor/midi-factory.ts';
import { projectTrackFolderMediaStateV12, TRACK_FOLDER_STATE_PROJECTION_MARKER } from '../src/common/editor/track-folder-media-runtime.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readTracktionLiveEdit } from '../src/soundscaper/tracktion-editor-edit.ts';
import { projectForTracktionEdit } from '../src/soundscaper/tracktion-editor-render.ts';
import { stageLegacyTracktionArchive } from '../src/soundscaper/tracktion-legacy-archive.ts';
import { buildLegacyTracktionEdit } from '../src/soundscaper/tracktion-legacy-edit.ts';
import { buildLegacyTracktionRouting } from '../src/soundscaper/tracktion-legacy-routing.ts';
import { projectTracktionMix, readTracktionMixProject } from '../src/soundscaper/tracktion-mix-project.ts';
import { rewriteScapeManifest } from './helpers/scape-archive-rewrite.js';
import { tracktionCueProject } from './helpers/tracktion-cue-project.ts';
import { tracktionFolderProject } from './helpers/tracktion-folder-project.ts';
import { tracktionVcaProject } from './helpers/tracktion-vca-project.ts';

test('Tracktion plays materialized assistance sources while retaining their authored provenance', () => {
	for (const key of ['org.soundscaper.local-assistance-audio-v1', 'org.soundscaper.local-assistance-tts-v1']) {
		const opaqueExtensions = { [key]: { version: 1, model: 'local-assistance' } };
		const project = createSoundscaperProject({ sampleRate: 48_000,
			sources: [{ id: 'derived', sampleRate: 24_000, frameCount: 12_000, channelCount: 1, opaqueExtensions }],
			tracks: [{ id: 'speech', type: 'audio', clipIds: ['speech-clip'] }],
			clips: [{ id: 'speech-clip', sourceId: 'derived', durationFrames: 24_000, sourceDurationFrames: 12_000 }],
		});
		const playable = readTracktionLiveEdit(project, { desktopHosted: true });
		assert.ok(playable);
		assert.match(playable.liveEdit.xml, /<AUDIOCLIP [^>]*\blength="0\.5"/u);
		assert.deepEqual(playable.project.sources[0]?.opaqueExtensions, opaqueExtensions);
		assert.doesNotMatch(playable.liveEdit.xml, /local-assistance/u);
	}
});

test('cue sends get distinct Tracktion buses and secondary outputs stay disconnected', () => {
	const { project } = tracktionCueProject();
	const tracks = project.tracks.filter(track => track.type === 'audio');
	let id = 0;
	const routing = buildLegacyTracktionRouting(project, tracks, new Map([['voice', 2]]), () => ++id, new Map());
	const sends = routing.sends({ kind: 'track', id: 'voice' });
	assert.deepEqual(sends.map(({ bus, position }) => ({ bus, position })), [
		{ bus: 0, position: 'pre-fader' }, { bus: 1, position: 'post-fader' },
	]);
	assert.equal(routing.destination({ kind: 'mixer-node', id: 'dialogue' }), '(default audio output)');
	assert.equal(routing.destination({ kind: 'mixer-node', id: 'monitor' }), '(none)');
	assert.equal(routing.masterOutputSilent, false);
});

test('a neutral-master delivery keeps bus and track VCA gains while its mute override opens them', () => {
	const { project: base } = tracktionVcaProject();
	const project = createSoundscaperProject({ ...base, mixer: { ...base.mixer,
		vcas: base.mixer.vcas.map(vca => ({ ...vca, mute: true })) } });
	const neutral = readTracktionMixProject(projectTracktionMix(project, { includeMaster: false, respectMuteSolo: false }));
	assert.ok(neutral);
	assert.deepEqual(neutral.mixer.vcas.map(({ gain, mute, members }) => ({ gain, mute, members })), [
		{ gain: .5, mute: false, members: [{ kind: 'track', id: 'voice' }, { kind: 'mixer-node', id: 'group' }] },
		{ gain: .5, mute: false, members: [{ kind: 'track', id: 'voice' }, { kind: 'mixer-node', id: 'post' }] },
	]);
	assert.equal(project.mixer.vcas[1]?.mute, true);
	assert.equal(project.mixer.vcas[1]?.members.at(-1)?.kind, 'master');
	const stem = stemProject(project, 'voice');
	assert.equal(stem.mixer.vcas[1]?.mute, true);
	assert.deepEqual(stem.mixer.vcas[1]?.members, [{ kind: 'track', id: 'voice' }, { kind: 'mixer-node', id: 'post' }]);
});

test('plays reversed MIDI as a trimmed WaveClip alongside inline notes on the same track', () => {
	const note = { id: 'voice', pitch: 69, startFrame: 0, durationFrames: 48_000, channel: 0, velocity: 100 };
	const clip = { sourceDurationFrames: 24_000, durationFrames: 24_000, sourceStartFrame: 6_000, notes: [note] };
	const first = createMidiClip({ ...clip, id: 'reversed', title: 'Reversed', sourceId: 'backward', reversed: true });
	const second = createMidiClip({ ...clip, id: 'score', title: 'Score', sourceId: 'forward', timelineStartFrame: 48_000 });
	const project = createSoundscaperProject({ sampleRate: 48_000, clips: [first, second],
		sources: ['backward', 'forward'].map(id => ({ id, frameCount: 48_000, channelCount: 1 })),
		tracks: [createMidiTrack({ id: 'keys', clipIds: [first.id, second.id] })],
	});
	assert.ok(projectForTracktionEdit(project));
	const { edit, omitMedia } = buildLegacyTracktionEdit(project, { timelineOnly: true });
	assert.match(edit, /<AUDIOCLIP [^>]*name="Reversed" start="0" length="0\.5" offset="0\.375"[^>]*isReversed="1"/u);
	assert.match(edit, /<MIDICLIP [^>]*name="Score"[^>]*>\s*<SEQUENCE[\s\S]+?<PLUGIN [^>]*type="4osc"/u);
	assert.doesNotMatch(edit.split('<AUDIOCLIP')[0]!, /type="4osc"/u);
	assert.equal(omitMedia('backward'), false);
	assert.equal(omitMedia('forward'), true);
	assert.throws(() => buildLegacyTracktionEdit(project), /legacy MIDI clip processing/u);

	const loop = { ...first, durationFrames: 48_000, opaqueExtensions: withClipLoop(first.opaqueExtensions, { periodFrames: 24_000, offsetFrames: 3_000 }) };
	const looped = { ...project, clips: [loop, project.clips[1]!] };
	assert.ok(projectForTracktionEdit(looped));
	assert.match(buildLegacyTracktionEdit(looped, { timelineOnly: true }).edit,
		/<AUDIOCLIP [^>]*name="Reversed"[^>]*length="1"[^>]*offset="0\.0625"[^>]*loopStart="0\.375" loopLength="0\.5"/u);
});

test('projects clip repeats as a single Tracktion source loop with an independent phase', () => {
	const input = { id: 'clip', title: 'Repeats', sourceId: 'source', sourceStartFrame: 6_000, sourceDurationFrames: 12_000,
		durationFrames: 96_000, timelineStartFrame: 24_000, opaqueExtensions: withClipLoop({}, { periodFrames: 12_000, offsetFrames: 3_000 }) };
	const project = createSoundscaperProject({ sampleRate: 48_000, clips: [input],
		sources: [{ id: 'source', sampleRate: 48_000, frameCount: 48_000, channelCount: 1 }],
		tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'] }],
	});
	assert.ok(projectForTracktionEdit(project));
	const { edit } = buildLegacyTracktionEdit(project, { timelineOnly: true, playbackRate: 2 });
	assert.equal([...edit.matchAll(/<AUDIOCLIP /gu)].length, 1);
	assert.match(edit, /name="Repeats" start="0\.25" length="1" offset="0\.03125" speed="2"[^>]*loopStart="0\.0625" loopLength="0\.125"/u);
});

test('stages a loop with its independent stretch and the separate transport rate', () => {
	const project = createSoundscaperProject({ sampleRate: 48_000,
		sources: [{ id: 'source', frameCount: 48_000, channelCount: 1 }],
		tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'] }],
		clips: [{ id: 'clip', sourceId: 'source', sourceStartFrame: 12_000, sourceDurationFrames: 24_000,
			durationFrames: 48_000, speedRatio: 2, pitchCents: 700,
			opaqueExtensions: withClipLoop({}, { periodFrames: 12_000, offsetFrames: 3_000 }) }],
	});
	assert.ok(projectForTracktionEdit(project));
	const { edit } = buildLegacyTracktionEdit(project, { timelineOnly: true, playbackRate: 2 });
	assert.match(edit, /length="0\.5" offset="0\.03125" speed="2"[^>]*loopStart="0\.0625" loopLength="0\.125"[^>]*soundscaperLoopProxyRate="2"[^>]*elastiqueMode="15" pitchChange="7"/u);
	const voice = { ...project, clips: [{ ...project.clips[0]!, preserveFormants: true }] };
	assert.ok(projectForTracktionEdit(voice));
	assert.match(buildLegacyTracktionEdit(voice, { timelineOnly: true, playbackRate: 2 }).edit,
		/soundscaperLoopProxyRate="2"[^>]*elastiqueMode="15"[^>]*elastiqueOptions="1\/0\/0\/1\/64"/u);
});

test('stages higher-clock pitch across a rounded clip length and retains the original media rate', () => {
	const project = createSoundscaperProject({ sampleRate: 48_000,
		sources: [{ id: 'source', sampleRate: 32_000, frameCount: 24_001, channelCount: 1 }],
		tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'] }],
		clips: [{ id: 'clip', sourceId: 'source', sourceStartFrame: 17, sourceDurationFrames: 10_003,
			durationFrames: 15_005, pitchCents: 1_200 }],
	});
	assert.ok(projectForTracktionEdit(project));
	const { edit, media } = buildLegacyTracktionEdit(project, { timelineOnly: true });
	assert.match(edit, /offset="0\.00053125" speed="1"[^>]*soundscaperStretchSampleRate="48000"[^>]*pitchChange="12"/u);
	assert.equal(media.get('source')?.source.sampleRate, 32_000);
	assert.equal(media.get('source')?.source.frameCount, 24_001);
});

test('stages MIDI formant preservation after synthesis and keeps the authored score', () => {
	const clip = createMidiClip({ id: 'voice', sourceId: 'source', sourceDurationFrames: 48_000, durationFrames: 48_000,
		pitchCents: 700, preserveFormants: true,
		notes: [{ id: 'n', pitch: 69, startFrame: 0, durationFrames: 48_000, channel: 0, velocity: 100 }] });
	const project = createSoundscaperProject({ sampleRate: 48_000, clips: [clip],
		sources: [{ id: 'source', frameCount: 48_000, channelCount: 1 }],
		tracks: [createMidiTrack({ id: 'keys', instrument: 'sine', clipIds: [clip.id] })],
	});
	assert.ok(projectForTracktionEdit(project));
	const { edit, omitMedia } = buildLegacyTracktionEdit(project, { timelineOnly: true, playbackRate: 2 });
	assert.match(edit, /<AUDIOCLIP [^>]*length="0\.5"[^>]*elastiqueMode="15"[^>]*pitchChange="7"[^>]*elastiqueOptions="1\/0\/0\/1\/64"/u);
	assert.doesNotMatch(edit, /<MIDICLIP|type="4osc"/u);
	assert.equal(omitMedia('source'), false);
	assert.throws(() => buildLegacyTracktionEdit(project), /MIDI clip’s formant-preserving transform/u);
});

test('projects warped MIDI and library instruments through their playable waveform sources', () => {
	const clip = createMidiClip({ id: 'notes', sourceId: 'source', sourceDurationFrames: 48_000, durationFrames: 48_000,
		notes: [{ id: 'middle', pitch: 69, startFrame: 12_000, durationFrames: 24_000, channel: 0, velocity: 100 }],
	});
	for (const instrument of ['sine', 'fluidsynth', 'libadlmidi'] as const) {
		const project = createSoundscaperProject({ sampleRate: 48_000,
			sources: [{ id: 'source', frameCount: 48_000, channelCount: instrument === 'sine' ? 1 : 2 }],
			tracks: [createMidiTrack({ id: 'keys', instrument, clipIds: [clip.id] })],
			clips: [instrument !== 'sine' ? clip : { ...clip, warpMap: { feature: 'audio-warp', points: [
				{ outer: 0, source: 0, mode: 'forward' }, { outer: 24_000, source: 36_000, mode: 'forward' },
				{ outer: 48_000, source: 48_000, mode: 'forward' },
			] } }],
		});
		assert.ok(projectForTracktionEdit(project), instrument);
		const { edit, omitMedia } = buildLegacyTracktionEdit(project, { timelineOnly: true });
		assert.match(edit, /<AUDIOCLIP [^>]*source="media\/\w+\.wav"/u);
		assert.doesNotMatch(edit, /<MIDICLIP|type="4osc"/u);
		assert.equal(omitMedia('source'), false);
		if (instrument === 'sine') assert.match(edit, /<POINT time="0\.5" sourceFrame="36000"\/>/u);
	}
});

test('a MIDI edge fade applies to the clip oscillator before the shared track rack', () => {
	const clip = createMidiClip({ id: 'notes', sourceId: 'source', durationFrames: 24_000, fadeInFrames: 96,
		fadeOutFrames: 4_800, fadeInShape: 1, fadeOutShape: .625, notes: [
			{ id: 'a', pitch: 69, startFrame: 0, durationFrames: 24_000, channel: 0, velocity: 100 },
		] });
	const project = createSoundscaperProject({ sampleRate: 48_000,
		sources: [{ id: 'source', frameCount: 24_000, channelCount: 2 }], clips: [clip],
		tracks: [createMidiTrack({ id: 'keys', instrument: 'sine', clipIds: [clip.id],
			effects: [{ id: 'echo', type: 'delay', enabled: true, params: { time: .5, feedback: 0, mix: 1 } }] })],
	});
	const staged = projectForTracktionEdit(project);
	assert.ok(staged);
	const { edit } = buildLegacyTracktionEdit(staged, { timelineOnly: true });
	assert.match(edit, /<TRACK [^>]*>[\s\S]*<PLUGIN [^>]*type="delay"[^>]*[\s\S]*<MIDICLIP [^>]*>[\s\S]*<PLUGIN [^>]*type="4osc"/u);
	assert.doesNotMatch(edit, /<PLUGIN [^>]*type="4osc"[^>]*>[\s\S]*<MIDICLIP/u);
	assert.match(edit, /<SOUNDSCAPERMIDIFADES [^>]*inDuration="0\.002"[^>]*outDuration="0\.1"[^>]*outExponent="0\.625"/u);
});

test('a multichannel MIDI clip has a single native insert rack and delay tail', () => {
	const clip = createMidiClip({ id: 'notes', title: 'Keys', sourceId: 'source', durationFrames: 24_000,
		effects: [{ id: 'echo', type: 'delay', enabled: true, params: { time: 4.5, feedback: 0, mix: 1 } }],
		notes: [
			{ id: 'a', pitch: 69, startFrame: 0, durationFrames: 24_000, channel: 0, velocity: 100 },
			{ id: 'b', pitch: 81, startFrame: 0, durationFrames: 24_000, channel: 15, velocity: 100 },
		] });
	const project = createSoundscaperProject({ clips: [clip], sources: [{ id: 'source', frameCount: 24_000, channelCount: 2 }],
		tracks: [createMidiTrack({ id: 'keys', instrument: 'sine', clipIds: [clip.id] })] });
	const staged = projectForTracktionEdit(project);
	assert.ok(staged);
	const { edit } = buildLegacyTracktionEdit(staged, { timelineOnly: true });
	assert.equal([...edit.matchAll(/<MIDICLIP /gu)].length, 1);
	assert.equal([...edit.matchAll(/type="4osc"/gu)].length, 2);
	assert.equal([...edit.matchAll(/type="delay"/gu)].length, 1);
	assert.match(edit, /soundscaperClipTails="1"/u);
	assert.match(edit, /<MIDICLIP [^>]*soundscaperClipRackTail="4\.5"[^>]*>\s*<SEQUENCE [^>]*channelNumber="1"/u);
	assert.match(edit, /<SOUNDSCAPERMIDICHANNEL>\s*<SEQUENCE [^>]*channelNumber="16"/u);
	const bypassed = { ...project, clips: [{ ...clip, effectsActive: false }] };
	assert.ok(projectForTracktionEdit(bypassed));
	assert.doesNotMatch(buildLegacyTracktionEdit(bypassed).edit, /type="delay"|soundscaperClipTail/u);
});

test('a multichannel MIDI clip stages its gain and envelope after its oscillators', () => {
	const clip = createMidiClip({ id: 'notes', sourceId: 'source', durationFrames: 24_000, sourceStartFrame: 4_800,
		gain: 3, envelope: [{ frame: 12_000, value: .5 }], notes: [
			{ id: 'a', pitch: 69, startFrame: 4_800, durationFrames: 24_000, channel: 0, velocity: 100 },
			{ id: 'b', pitch: 81, startFrame: 4_800, durationFrames: 24_000, channel: 1, velocity: 100 },
		] });
	const silent = createMidiClip({ id: 'silent', title: 'Silent', sourceId: 'source', durationFrames: 24_000, gain: 0 });
	const project = createSoundscaperProject({ sampleRate: 48_000, clips: [clip, silent],
		sources: [{ id: 'source', frameCount: 28_800, channelCount: 2 }],
		tracks: [createMidiTrack({ id: 'keys', instrument: 'sine', clipIds: [clip.id, silent.id] })],
	});
	const staged = projectForTracktionEdit(project);
	assert.ok(staged);
	const { edit } = buildLegacyTracktionEdit(staged, { timelineOnly: true });
	const channelEnvelopes = [...edit.matchAll(/<SOUNDSCAPERCLIPGAIN sourceOffset="0\.1" multiplier="3">([\s\S]*?)<\/SOUNDSCAPERCLIPGAIN>/gu)];
	assert.equal(channelEnvelopes.length, 1);
	assert.match(channelEnvelopes[0]![1]!, /<POINT time="0" value="1" linear="1"\/>\s*<POINT time="0\.25" value="0\.5" linear="1"\/>/u);
	assert.match(edit, /<SOUNDSCAPERCLIPGAIN sourceOffset="0" multiplier="0"\/>/u);
	assert.equal([...edit.matchAll(/type="4osc"/gu)].length, 3, 'only the clip graphs host oscillators');
	assert.equal(buildLegacyTracktionEdit(project).edit, edit, 'native Edit conversion retains the same gain controls');
});

test('Tracktion stages MIDI channel pan for stereo sources and retains the geometry of legacy mono sources', () => {
	const clip = createMidiClip({ id: 'notes', sourceId: 'source', sourceStartFrame: 4_800, durationFrames: 19_200,
		notes: [{ id: 'a', pitch: 69, startFrame: 0, durationFrames: 24_000, channel: 0, velocity: 100 }],
		interchange: { tempos: [], signatures: [], events: [
			{ frame: 1_000, status: 0xb0, data: [10, 127] },
			{ frame: 2_000, status: 0xb0, data: [7, 0] },
			{ frame: 9_600, status: 0xb0, data: [7, 127] },
		] },
	});
	const tracks = [createMidiTrack({ id: 'keys', instrument: 'sine', clipIds: [clip.id] })];
	const source = { id: 'source', sampleRate: 48_000, frameCount: 24_000 };
	const makeEdit = (channelCount: number) => buildLegacyTracktionEdit(createSoundscaperProject({
		sampleRate: 48_000, clips: [clip], sources: [{ ...source, channelCount }], tracks,
	}), { timelineOnly: true }).edit;
	const stereo = makeEdit(2);
	assert.match(stereo, /<MIDICLIP [^>]*>[\s\S]*<PLUGIN [^>]*type="4osc"[\s\S]*<SOUNDSCAPERMIDIMIX sourceOffset="0\.1">/u);
	assert.match(stereo, /<LEFT>\s*<POINT time="0" value="0"\/>\s*<POINT time="0\.1" value="0"\/>\s*<\/LEFT>/u);
	assert.match(stereo, /<RIGHT>\s*<POINT time="0" value="0"\/>\s*<POINT time="0\.1" value="1"\/>/u);
	const mono = makeEdit(1);
	assert.match(mono, /<PLUGIN [^>]*soundscaperPanChannels="1"/u);
	assert.match(mono, /<LEFT>([\s\S]*?)<\/LEFT><RIGHT>\1<\/RIGHT>/u);
});

test('Tracktion preserves causal same-frame MIDI key releases in its playable notes', () => {
	const releaseId = 'omni-off';
	const clip = createMidiClip({ id: 'notes', sourceId: 'source', durationFrames: 24_000, notes: [
		{ id: 'sustained', pitch: 69, startFrame: 0, durationFrames: 24_000, channel: 0, velocity: 100,
			onsetStop: { kind: 'all-notes-off', channel: 0, frame: 0, releaseId, soundEndFrame: 12_000 } },
		{ id: 'panic', pitch: 72, startFrame: 0, durationFrames: 24_000, channel: 0, velocity: 100,
			onsetStop: { kind: 'all-sound-off', channel: 0, frame: 0 } },
		{ id: 'after-release', pitch: 81, startFrame: 0, durationFrames: 24_000, channel: 0, velocity: 100 },
	], interchange: { tempos: [], signatures: [], events: [
		{ frame: 0, status: 0xb0, data: [120, 0] },
		{ frame: 0, status: 0xb0, data: [64, 127] },
		{ frame: 0, status: 0xb0, data: [124, 0], releaseId },
		{ frame: 12_000, status: 0xb0, data: [64, 0] },
	] } });
	const project = createSoundscaperProject({ sampleRate: 48_000, clips: [clip],
		sources: [{ id: 'source', frameCount: 24_000, channelCount: 1 }],
		tracks: [createMidiTrack({ id: 'keys', instrument: 'sine', clipIds: [clip.id] })],
	});
	assert.ok(projectForTracktionEdit(project));
	const { edit } = buildLegacyTracktionEdit(project, { timelineOnly: true });
	assert.match(edit, /<NOTE p="69" b="0" l="0\.5"/u);
	assert.match(edit, /<NOTE p="81" b="0" l="1"/u);
	assert.doesNotMatch(edit, /<NOTE p="72"|<CONTROL [^>]*type="(?:64|124)"/u);
	assert.match(edit, /<MIDICLIP [^>]*>[\s\S]*<CONTROL [^>]*type="120"[\s\S]*soundscaperMidiPanic="1"/u);
});

test('Tracktion projects a pedal-held Poly chord through a Mono interval and back', () => {
	const clip = createMidiClip({ id: 'notes', sourceId: 'source', durationFrames: 24_000, notes: [
		{ id: 'low', pitch: 57, startFrame: 0, durationFrames: 24_000, channel: 0, velocity: 100 },
		{ id: 'high', pitch: 69, startFrame: 2_400, durationFrames: 21_600, channel: 0, velocity: 90 },
		{ id: 'other-channel', pitch: 81, startFrame: 0, durationFrames: 24_000, channel: 1, velocity: 100 },
	], interchange: { tempos: [], signatures: [], events: [
		{ frame: 0, status: 0xb0, data: [64, 127] },
		{ frame: 4_800, status: 0xb0, data: [126, 1], releaseId: 'mono' },
		{ frame: 12_000, status: 0xb0, data: [127, 0], releaseId: 'poly' },
		{ frame: 19_200, status: 0xb0, data: [64, 0] },
	] } });
	const project = createSoundscaperProject({ sampleRate: 48_000, clips: [clip],
		sources: [{ id: 'source', frameCount: 24_000, channelCount: 1 }],
		tracks: [createMidiTrack({ id: 'keys', instrument: 'sine', clipIds: [clip.id] })],
	});
	const { edit } = buildLegacyTracktionEdit(project, { timelineOnly: true });
	const notes = [...edit.matchAll(/<NOTE p="(\d+)" b="([^"]+)" l="([^"]+)" v="(\d+)" c="0"(?: lift="(127)")?\/>/gu)];
	assert.deepEqual(notes.map(([, pitch, start, length, velocity, lift]) =>
		[Number(pitch), Math.round(Number(start) * 24_000), Math.round(Number(length) * 24_000), Number(velocity), Number(lift ?? 0)]), [
		[57, 0, 4_800, 100, 127], [57, 12_000, 7_200, 100, 0], [69, 2_400, 16_800, 90, 0], [81, 0, 24_000, 100, 0],
	]);
	assert.equal([...edit.matchAll(/<PLUGIN [^>]*soundscaperMidiSwitches="1"/gu)].length, 1);
	assert.match(edit, /<MIDICLIP [^>]*soundscaperMidiSwitches="1"/u);
	assert.doesNotMatch(edit, /<CONTROL [^>]*type="(?:64|126|127)"/u);
});

test('Tracktion stages the pitch in effect at a saved MIDI trim and folds same-frame RPN changes', () => {
	const clip = createMidiClip({ id: 'notes', sourceId: 'source', sourceStartFrame: 9_600, durationFrames: 9_600,
		notes: [{ id: 'held', pitch: 69, startFrame: 0, durationFrames: 24_000, channel: 0, velocity: 100 }],
		interchange: { tempos: [], signatures: [], events: [
			{ frame: 0, status: 0xb0, data: [101, 0] }, { frame: 0, status: 0xb0, data: [100, 0] },
			{ frame: 0, status: 0xb0, data: [6, 12] }, { frame: 2_400, status: 0xe0, data: [127, 127] },
			{ frame: 12_000, status: 0xb0, data: [6, 7] }, { frame: 12_000, status: 0xb0, data: [38, 50] },
			{ frame: 14_400, status: 0xb0, data: [121, 0] }, { frame: 15_000, status: 0xb0, data: [6, 12] },
			{ frame: 16_800, status: 0xe0, data: [0, 0] }, { frame: 19_200, status: 0xe0, data: [0, 64] },
		] },
	});
	const project = createSoundscaperProject({ sampleRate: 48_000, clips: [clip],
		sources: [{ id: 'source', sampleRate: 48_000, frameCount: 24_000, channelCount: 1 }],
		tracks: [createMidiTrack({ id: 'keys', instrument: 'sine', clipIds: [clip.id] })],
	});
	const { edit } = buildLegacyTracktionEdit(project, { timelineOnly: true });
	const curve = /<SOUNDSCAPERMIDIBEND sourceOffset="0\.2">([\s\S]*?)<\/SOUNDSCAPERMIDIBEND>/u.exec(edit)?.[1];
	assert.ok(curve);
	const points = [...curve.matchAll(/<POINT time="([^"]+)" value="([^"]+)"\/>/gu)];
	assert.deepEqual(points.map(([, time, value]) => [Number(time), Math.round(Number(value) * 16_384)]),
		[[0, 24 * 8191], [0.05, 15 * 8191], [0.1, 0], [0.15, -15 * 8192]]);
});

test('Tracktion retains native audio and MIDI clip groups during playback and isolates the cut preview', () => {
	const groupId = 'voice-and-keys';
	const body = { sourceId: 'source', sourceDurationFrames: 48_000, durationFrames: 48_000 };
	const project = createSoundscaperProject({ sampleRate: 48_000,
		sources: [{ id: 'source', frameCount: 48_000, channelCount: 2 }],
		tracks: [{ id: 'voice', type: 'audio', clipIds: ['voice-clip', 'other-clip'] },
			createMidiTrack({ id: 'keys', instrument: 'sine', clipIds: ['keys-clip'] })],
		clips: [{ ...body, id: 'voice-clip', title: 'Voice', groupId },
			{ ...body, id: 'other-clip', title: 'Other', timelineStartFrame: 48_000, groupId: 'other' },
			createMidiClip({ ...body, id: 'keys-clip', title: 'Keys', groupId, notes: [
				{ id: 'a', pitch: 69, startFrame: 0, durationFrames: 12_000, channel: 1, velocity: 100 },
			] })],
	});
	const playable = projectForTracktionEdit(project);
	assert.ok(playable);
	const { edit } = buildLegacyTracktionEdit(playable, { timelineOnly: true });
	const groups = [...edit.matchAll(/<(?:AUDIO|MIDI)CLIP [^>]*\bname="([^"]+)"[^>]*\bgroupID="(\d+)"/gu)];
	assert.deepEqual(groups.map(([, name]) => name), ['Voice', 'Other', 'Keys']);
	assert.equal(groups[0]?.[2], groups[2]?.[2]);
	assert.notEqual(groups[0]?.[2], groups[1]?.[2]);
	for (const [, , id] of groups) assert.ok(!edit.includes(` id="${id}"`));
	assert.throws(() => buildLegacyTracktionEdit(project), /clip groups/u);
	const preview = { previewTrackId: 'voice', timelineOnly: true } as const;
	assert.ok(projectForTracktionEdit(project, preview));
	const previewEdit = buildLegacyTracktionEdit(project, preview).edit;
	assert.match(previewEdit, /<AUDIOCLIP [^>]*name="Voice"/u);
	assert.doesNotMatch(previewEdit, /groupID|<MIDICLIP/u);
	assert.equal(project.clips.find(({ id }) => id === 'voice-clip')?.groupId, groupId);
});

test('Tracktion staging keeps trusted folder gates and isolated stem overrides out of the saved project', () => {
	const project = tracktionFolderProject({ mute: true, solo: true });
	const media = projectTrackFolderMediaStateV12(project);
	const staged = projectForTracktionEdit(media);
	assert.ok(staged);
	assert.equal(Object.hasOwn(staged, TRACK_FOLDER_STATE_PROJECTION_MARKER), false);
	assert.deepEqual(staged.tracks.map(track => track.type === 'audio' && [track.mute, track.solo]),
		[[true, false], [true, true], [false, false]]);
	assert.equal(staged.automationLanes.length, 0);
	assert.equal(project.automationLanes.length, 1);
	assert.equal(project.trackFolders[0]!.mute, true);
	assert.equal(project.trackFolders[1]!.solo, true);
	assert.deepEqual(staged.mixer, project.mixer);
	assert.equal(projectForTracktionEdit({ ...media }), null, 'a copied marker cannot grant custody');
	assert.throws(() => buildLegacyTracktionEdit(project), /track folders/u);
	const { edit } = buildLegacyTracktionEdit(staged, { timelineOnly: true });
	assert.match(edit, /<TRACK [^>]*name="Ambience"[^>]*>\s*<PLUGIN [^>]*type="auxsend"[^>]*\/>\s*<PLUGIN [^>]*type="volume"[^>]*>\s*<SOUNDSCAPERMUTE>\s*<POINT time="0" value="1"/u);

	const stem = projectForTracktionEdit(stemProject(media, 'ambience'));
	assert.ok(stem);
	assert.deepEqual(stem.tracks.map(track => track.type === 'audio' && [track.mute, track.solo]),
		[[true, false], [false, false], [true, false]]);
});

test('the Tracktion archive converter checks the PCM digest before writing an Edit', async () => {
	const original = await legacySoundscaperArchive();
	const corrupt = await rewriteScapeManifest(original, (manifest: { assets: { sha256: string }[] }) => {
		manifest.assets[0]!.sha256 = '0'.repeat(64);
	});
	const files: string[] = [];
	await assert.rejects(stageLegacyTracktionArchive(corrupt, {
		async writeFile(path, write) {
			files.push(path);
			await write(async () => {});
		},
	}), /SHA-256 verification/u);
	assert.deepEqual(files, ['media/00000000000000000000000000000001.wav']);
});

test('Tracktion projects imported MIDI onto the destination clock after a move and trim', () => {
	for (const anchor of ['sample', 'musical'] as const) {
		const clip = createMidiClip({ id: 'clip', sourceId: 'score', timelineStartFrame: 12_000, sourceStartFrame: 6_000,
			durationFrames: 30_000, anchor, ...(anchor === 'musical' && { musicalStartBeat: { num: 1, den: 2 }, musicalExtent: 'fixedSamples' }),
			notes: [
				{ id: 'mid', pitch: 69, startFrame: 12_000, durationFrames: 12_000, velocity: 100, releaseVelocity: 127, channel: 0 },
				{ id: 'end', pitch: 81, startFrame: 30_000, durationFrames: 4_800, velocity: 100, channel: 0 },
				{ id: 'silent', pitch: 57, startFrame: 8_000, durationFrames: 26_000, velocity: 0, channel: 0 },
			], interchange: {
				events: [{ frame: 21_000, status: 0xff, metaType: 6, data: [65] }],
				tempos: [{ frame: 0, bpm: 1_200 }, { frame: 12_000, bpm: 60 }],
				signatures: [{ frame: 0, numerator: 4, denominator: 4 },
					{ frame: 12_000, numerator: 3, denominator: 8, clocksPerMetronomeClick: 36 }],
			},
		});
		const project = createSoundscaperProject({ sampleRate: 48_000, clips: [clip],
			sources: [{ id: 'score', sampleRate: 48_000, frameCount: 36_000, channelCount: 1 }],
			tracks: [createMidiTrack({ id: 'keys', instrument: 'sine', clipIds: [clip.id] })],
			tempoMap: { events: [{ id: 'normal', beat: 0, bpm: 120 }, { id: 'slower', beat: { num: 3, den: 4 }, bpm: 90 }] },
			signatureMap: { events: [{ id: 'quarter', bar: 0, numerator: 1, denominator: 4 },
				{ id: 'compound', bar: 1, numerator: 6, denominator: 8 }] },
		});
		const { edit } = buildLegacyTracktionEdit(project);
		assert.match(edit, /<MIDICLIP [^>]* start="0\.25" length="0\.625" offset="0\.125"/u);
		const notes = [...edit.matchAll(/<NOTE p="(\d+)" b="([^"]+)" l="([^"]+)" v="100" c="0"\/>/gu)];
		assert.deepEqual(notes.map(([, pitch, start, length]) =>
			[Number(pitch), Math.round(Number(start) * 1_000), Math.round(Number(length) * 1_000)]), [[69, 500, 500], [81, 1_375, 300]]);
		assert.match(edit, /<TEMPO startBeat="0\.75" bpm="90"/u);
		assert.match(edit, /<TIMESIG startBeat="1" numerator="6" denominator="8"/u);
		assert.doesNotMatch(edit, /<NOTE p="57"|bpm="(?:60|1200)"|lift="127"/u);
	}
});

test('Tracktion retimes MIDI notes, channel gain, and pitch bend together across meter changes', () => {
	for (const options of [
		{ speedRatio: 2, linkPitchAndTempo: true },
		{ speedRatio: 2, pitchCents: 700 },
		{ anchor: 'musical', musicalExtent: 'beat', musicalStartBeat: { num: 1, den: 2 },
			musicalDurationBeats: { num: 17, den: 32 } },
	] as const) {
		const clip = createMidiClip({ id: 'clip', sourceId: 'score', timelineStartFrame: 12_000, sourceStartFrame: 6_000,
			sourceDurationFrames: 30_000, durationFrames: 15_000, ...options,
			notes: [
				{ id: 'mid', pitch: 69, startFrame: 12_000, durationFrames: 12_000, velocity: 100, channel: 0 },
				{ id: 'end', pitch: 81, startFrame: 30_000, durationFrames: 4_800, velocity: 100, channel: 0 },
			], interchange: { tempos: [], signatures: [], events: [
				{ frame: 2_400, status: 0xb0, data: [7, 0] },
				{ frame: 9_600, status: 0xb0, data: [7, 127] },
				{ frame: 18_000, status: 0xe0, data: [0, 96] },
			] },
		});
		const project = createSoundscaperProject({ sampleRate: 48_000, clips: [clip],
			sources: [{ id: 'score', sampleRate: 48_000, frameCount: 36_000, channelCount: 1 }],
			tracks: [createMidiTrack({ id: 'keys', instrument: 'sine', clipIds: [clip.id] })],
			tempoMap: { events: [{ id: 'normal', beat: 0, bpm: 120 }, { id: 'slower', beat: { num: 3, den: 4 }, bpm: 90 }] },
			signatureMap: { events: [{ id: 'quarter', bar: 0, numerator: 1, denominator: 4 },
				{ id: 'compound', bar: 1, numerator: 6, denominator: 8 }] },
		});
		assert.ok(projectForTracktionEdit(project));
		const { edit } = buildLegacyTracktionEdit(project);
		assert.match(edit, /<MIDICLIP [^>]* start="0\.25" length="0\.3125" offset="0\.0625"/u);
		const notes = [...edit.matchAll(/<NOTE p="(\d+)" b="([^"]+)" l="([^"]+)" v="100" c="0"\/>/gu)];
		assert.deepEqual(notes.map(([, pitch, start, length]) =>
			[Number(pitch), Math.round(Number(start) * 16_000), Math.round(Number(length) * 16_000)]),
		[[69, 4_000, 3_500], [81, 9_000, 1_400]]);
		assert.match(edit, /<SOUNDSCAPERMIDIMIX sourceOffset="0\.0625">\s*<LEFT>\s*<POINT time="0" value="0"\/>\s*<POINT time="0\.0375" value="1"/u);
		assert.match(edit, /<SOUNDSCAPERMIDIBEND sourceOffset="0\.0625">[\s\S]*<POINT time="0\.125" value="1/u);
		const transpose = 'linkPitchAndTempo' in options ? 12 : 'pitchCents' in options ? 7 : 0;
		assert.equal(Number(/soundscaperTranspose="([^"]+)"/u.exec(edit)?.[1] ?? 0), transpose);

		const faster = buildLegacyTracktionEdit(project, { timelineOnly: true, playbackRate: 2 }).edit;
		assert.match(faster, /<MIDICLIP [^>]* start="0\.125" length="0\.15625" offset="0\.03125" sync="1"/u);
		assert.match(faster, /<SOUNDSCAPERMIDIBEND sourceOffset="0\.03125">[\s\S]*<POINT time="0\.0625" value="1/u);
		assert.equal(Number(/soundscaperTranspose="([^"]+)"/u.exec(faster)?.[1]), transpose + 12);
	}
});

test('Tracktion uses denominator pulses and resolves musical clips and pan across a held tempo change', () => {
	const project = createSoundscaperProject({
		sampleRate: 48_000,
		tempoMap: { mode: 'musical', events: [
			{ id: 'start', beat: 0, bpm: 120 },
			{ id: 'slower', beat: { num: 19, den: 4 }, bpm: 90 },
		] },
		signatureMap: { events: [
			{ id: 'simple', bar: 0, numerator: 4, denominator: 4 },
			{ id: 'compound', bar: 1, numerator: 6, denominator: 8 },
			{ id: 'triple', bar: 2, numerator: 3, denominator: 4 },
		] },
		sources: [{ id: 'tone', frameCount: 19_200, channelCount: 1 }],
		clips: [{ id: 'clip', sourceId: 'tone', sourceDurationFrames: 19_200, durationFrames: 19_200,
			anchor: 'musical', musicalExtent: 'fixedSamples', musicalStartBeat: { num: 19, den: 4 } }],
		tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'] }],
		automationLanes: [{
			id: 'pan', address: { kind: 'strip', strip: { kind: 'track', id: 'track' }, parameterId: 'pan' },
			timebase: 'musical-beats', points: [{ id: 'left', position: { num: 4, den: 1 }, value: -1 },
				{ id: 'right', position: { num: 7, den: 1 }, value: 1 }],
			segments: [{ kind: 'linear' }],
		}],
	});
	const { edit } = buildLegacyTracktionEdit(project);
	assert.match(edit, /<TEMPO startBeat="5.5" bpm="90" curve="1"\/>/u);
	assert.match(edit, /<TIMESIG startBeat="10" numerator="3" denominator="4"\/>/u);
	assert.match(edit, /<AUDIOCLIP [^>]* start="2.375" length="0.4"[^>]* sync="0"/u);
	assert.match(edit, /<POINT t="2.375" v="-0.5" c="0"\/>/u);
	assert.match(edit, /<POINT t="3.875" v="1" c="1"\/>/u);
	assert.equal(project.clips[0]?.timelineStartFrame, undefined);
});

test('Tracktion preserves musical warp marker timing and absolute source coordinates at double speed', () => {
	const project = createSoundscaperProject({
		sampleRate: 48_000,
		tempoMap: { mode: 'musical', events: [{ id: 'start', beat: 0, bpm: 120 }, { id: 'slower', beat: 3, bpm: 60 }] },
		sources: [{ id: 'tone', sampleRate: 44_100, frameCount: 44_100, channelCount: 1 }],
		tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'] }],
		clips: [{ id: 'clip', sourceId: 'tone', sourceStartFrame: 4_410, sourceDurationFrames: 22_050,
			anchor: 'musical', musicalExtent: 'beat', musicalStartBeat: 2, musicalDurationBeats: 2,
			warpMap: { feature: 'audio-warp', points: [
				{ outer: 0, source: 4_410, mode: 'forward' }, { outer: { num: 1, den: 2 }, source: 11_025, mode: 'forward' },
				{ outer: 2, source: 26_460, mode: 'forward' },
			] },
		}],
	});
	const { edit } = buildLegacyTracktionEdit(project, { playbackRate: 2 });
	assert.match(edit, /<AUDIOCLIP [^>]* start="0.5" length="0.75" offset="0" speed="1" sync="1"/u);
	assert.deepEqual([...edit.matchAll(/<POINT time="([^"]+)" sourceFrame="([^"]+)"\/>/gu)].map(([, time, source]) => [Number(time), Number(source)]),
		[[0, 4_410], [.125, 11_025], [.25, 16_170], [.75, 26_460]]);
});

test('Tracktion stages the linked and independent speed clocks for the same trimmed source', () => {
	const input = {
		sampleRate: 48_000,
		sources: [{ id: 'tone', sampleRate: 44_100, frameCount: 44_100, channelCount: 2 }],
		tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'] }],
	};
	const clip = { id: 'clip', sourceId: 'tone', sourceStartFrame: 4_410, sourceDurationFrames: 22_050,
		durationFrames: 12_000, timelineStartFrame: 6_000, speedRatio: 2 };
	const linked = createSoundscaperProject({ ...input, clips: [{ ...clip, reversed: true, linkPitchAndTempo: true, pitchCents: 300 }] });
	const { edit: rateEdit } = buildLegacyTracktionEdit(linked, { playbackRate: 2 });
	assert.match(rateEdit, /<AUDIOCLIP [^>]* start="0.0625" length="0.125" offset="0" speed="1" sync="1" isReversed="1" elastiqueMode="0"/u);
	assert.match(rateEdit, /<POINT time="0" sourceFrame="17640"\/>\n<POINT time="0.125" sourceFrame="39690"\/>/u);
	assert.ok(!rateEdit.includes('pitchChange='));
	const independent = createSoundscaperProject({ ...input, clips: [clip] });
	const { edit: stretchEdit } = buildLegacyTracktionEdit(independent);
	assert.match(stretchEdit, /<AUDIOCLIP [^>]* start="0.125" length="0.25" offset="0.05" speed="2" sync="1" isReversed="0" elastiqueMode="15"/u);
});
