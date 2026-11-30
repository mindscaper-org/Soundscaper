/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { autoDuckProject } from '../native/soundscaper-tracktion/tests/auto_duck_fixture.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readTracktionLiveEdit, tracktionLiveClipMove, tracktionLiveRackChange } from '../src/soundscaper/tracktion-editor-edit.ts';
import { createTracktionRackSettingsControl, createTracktionRackSettingsSender } from '../src/soundscaper/tracktion-editor-rack-settings.ts';
import { tracktionLiveParametricEq } from '../src/soundscaper/tracktion-live-parametric-eq.ts';
import { tracktionParametricEqId } from '../src/soundscaper/tracktion-parametric-eq-contract.ts';
import { readTracktionRackSettings, tracktionRackEffectId } from '../src/soundscaper/tracktion-rack-settings-contract.ts';
import { readTracktionLiveRackControl } from '../src/soundscaper/tracktion-rack-control.ts';
import { deferred } from './helpers/async-test-control.ts';

const project = createSoundscaperProject({
	sampleRate: 48_000,
	sources: [{ id: 'source', channelCount: 1, frameCount: 48_000, storageKey: 'original-audio' }],
	tracks: [{ id: 'track', type: 'audio', clipIds: ['first', 'second'] }],
	clips: [
		{ id: 'first', sourceId: 'source', timelineStartFrame: 0, sourceDurationFrames: 48_000, durationFrames: 48_000, title: 'The "first" <clip>' },
		{ id: 'second', sourceId: 'source', timelineStartFrame: 96_000, sourceDurationFrames: 48_000, durationFrames: 48_000 },
	],
});

function snapshot(input: unknown) {
	const staged = readTracktionLiveEdit(input);
	assert.ok(staged);
	return staged.liveEdit;
}

test('isolates one same-track WaveClip placement and reuses its Tracktion IDs for later moves', () => {
	const change = (start: number) => snapshot({ ...project, clips: project.clips.map(clip =>
		clip.id === 'first' ? { ...clip, timelineStartFrame: start } : clip) });
	const first = change(0), second = change(12_000), third = change(24_000);
	const move = tracktionLiveClipMove(first, second);
	assert.deepEqual(move, { kind: 'moveClip', clipId: '4', trackId: '2', start: 12_000 });
	assert.deepEqual(tracktionLiveClipMove(second, third), { ...move, start: 24_000 });
	assert.equal(tracktionLiveClipMove(third, third), 'unchanged');
});

test('rebuilds when the move changes crossfades, moves another clip, or changes source media or mix', () => {
	const first = snapshot(project);
	for (const replacement of [
		{ ...project, clips: project.clips.map(clip => clip.id === 'first' ? { ...clip, timelineStartFrame: 72_000 } : clip) },
		{ ...project, clips: project.clips.map(clip => ({ ...clip, timelineStartFrame: (clip.timelineStartFrame ?? 0) + 1_200 })) },
		{ ...project, sources: project.sources.map(source => ({ ...source, storageKey: 'different-audio' })) },
		{ ...project, master: { ...project.master, gain: .5 } },
	]) assert.equal(tracktionLiveClipMove(first, snapshot(replacement)), null);
});

test('keeps the graph for one Tremolo control or Echo decay and isolates changes to other geometry', () => {
	const tremolo = { type: 'tremolo', id: 'oscillator', enabled: true, params: { frequency: 4, depth: 90 } };
	const echo = { type: 'audacity-echo', id: 'echo', enabled: true, params: { delaySeconds: .16, decay: .72 } };
	function withRack(effects: readonly (typeof tremolo | typeof echo)[], gain = 1) {
		return snapshot(createSoundscaperProject({ ...project, master: { ...project.master, effects, gain } }));
	}
	const current = withRack([tremolo, echo]);
	const faster = { ...tremolo, params: { ...tremolo.params, frequency: 9.5 } };
	const quieter = { ...echo, params: { ...echo.params, decay: .35 } };
	assert.deepEqual(readTracktionLiveRackControl(current, withRack([faster, echo])),
		{ kind: 'setRackControl', pluginId: /<PLUGIN type="soundscaperTremolo" id="(\d+)"/u.exec(current.xml)![1], control: 'frequency', value: 9.5 });
	assert.deepEqual(readTracktionLiveRackControl(current, withRack([tremolo, quieter])),
		{ kind: 'setRackControl', pluginId: /<PLUGIN type="delay" id="(\d+)"/u.exec(current.xml)![1], control: 'decay', value: .35 });
	assert.equal(readTracktionLiveRackControl(current, withRack([faster, quieter])), null);
	assert.equal(readTracktionLiveRackControl(current, withRack([tremolo, quieter], .5)), null);
	assert.equal(readTracktionLiveRackControl(current, withRack([tremolo, { ...echo, params: { ...echo.params, delaySeconds: .5 } }])), null);
});

test('adopts EQ output and topology changes on the same Tracktion Edit', () => {
	const band = { id: 'low & middle', type: 'peaking', enabled: true, frequency: 700, gain: 3, q: 2, slope: 12 };
	function withEq(outputGain: number, bands: readonly typeof band[], gain = 1) {
		return createSoundscaperProject({ ...project, master: { ...project.master, gain,
			effects: [{ id: 'eq', enabled: true, type: 'eq', params: { outputGain, bands } }] } });
	}
	const before = withEq(0, []);
	const after = withEq(6, [band]);
	assert.deepEqual(tracktionLiveParametricEq(snapshot(before), snapshot(after), after),
		{ kind: 'setParametricEq', eqId: tracktionParametricEqId('master', null, 'eq'),
			settings: { outputGain: 6, bands: [{ slot: band.id, shape: 0, slope: 12, frequency: 700, gain: 3, q: 2, active: true }] },
			immediate: false });
	const mixerEdit = withEq(6, [band], .5);
	assert.equal(tracktionLiveParametricEq(snapshot(before), snapshot(mixerEdit), mixerEdit), null);
});

test('updates Noise Gate controls without replacing the Edit when lookahead is unchanged', () => {
	function withGate(params: Readonly<Record<string, unknown>>) {
		const effects = [{ id: 'gate', type: 'noise-gate', params, enabled: true }];
		return createSoundscaperProject({ ...project, master: { ...project.master, effects } });
	}
	const before = withGate({ lookahead: .01, rangeDb: -72, stereoLink: 'independent' });
	const edited = withGate({ lookahead: .01, rangeDb: -54, stereoLink: 'linked' });
	assert.deepEqual(tracktionLiveRackChange(snapshot(before), snapshot(edited), edited), {
		kind: 'setRackEffectSettings', rackId: tracktionRackEffectId('master', null, 'gate'), effectType: 'noise-gate',
		settings: { threshold: -40, attack: .01, lookahead: .01, hold: .05, release: .1, rangeDb: -54, gateFrequency: 0, stereoLink: 1 },
	});
	const changedDelay = withGate({ lookahead: .025, rangeDb: -54, stereoLink: 'linked' });
	assert.equal(tracktionLiveRackChange(snapshot(edited), snapshot(changedDelay), changedDelay), null);
});

test('updates Auto Duck amount and threshold on the playing Edit and rebuilds for longer lookahead', () => {
	const { project: fixture, effect } = autoDuckProject(false);
	const settings = { ...effect.params, duckAmountDb: -16, thresholdDb: -26 };
	const withSettings = (params: Readonly<Record<string, unknown>>) => createSoundscaperProject({ ...fixture,
		tracks: fixture.tracks.map(track => track.id === 'programme' ? { ...track, effects: [{ ...effect, params }] } : track),
	});
	const edited = withSettings(settings);
	assert.deepEqual(tracktionLiveRackChange(snapshot(fixture), snapshot(edited), edited), {
		kind: 'setRackEffectSettings', rackId: tracktionRackEffectId('track', 'programme', 'duck'),
		effectType: 'audacity-auto-duck', settings,
	});
	const changedDelay = withSettings({ ...settings, maximumPause: .031 });
	assert.equal(tracktionLiveRackChange(snapshot(edited), snapshot(changedDelay), changedDelay), null);
});

test('sends Vocoder levels, output mode and band count to the active Tracktion insert', () => {
	const withVocoder = (params: Readonly<Record<string, unknown>>) => createSoundscaperProject({ ...project,
		tracks: project.tracks.map(track => ({ ...track, effects: [{ type: 'vocoder', id: 'voice', params, enabled: true }] })),
	});
	const before = withVocoder({});
	const after = withVocoder({ bands: 120, outputMode: 'right-only', carrierLevel: 25, noiseLevel: 15 });
	assert.deepEqual(tracktionLiveRackChange(snapshot(before), snapshot(after), after), {
		kind: 'setRackEffectSettings', rackId: tracktionRackEffectId('track', 'track', 'voice'), effectType: 'vocoder',
		settings: { bands: 120, distance: 20, carrierLevel: 25, noiseLevel: 15, radarLevel: 0, radarFrequency: 30, outputGain: 0, outputMode: 1 },
	});
});

test('keeps multi-tap Delay history for gain and shorter taps and rebuilds for pitch or more storage', () => {
	const withDelay = (params: Readonly<Record<string, unknown>>) => createSoundscaperProject({ ...project,
		tracks: project.tracks.map(track => ({ ...track, effects: [{ type: 'multi-tap-delay', id: 'delay', params, enabled: true }] })),
	});
	const initial = { time: .1, echoes: 4, echoGain: -6, pitchShift: 0, mix: 1 };
	const before = withDelay(initial);
	const next = { ...initial, time: .07, echoGain: -8, delayType: 'bouncing-ball' };
	const after = withDelay(next);
	assert.deepEqual(tracktionLiveRackChange(snapshot(before), snapshot(after), after), {
		kind: 'setRackEffectSettings', rackId: tracktionRackEffectId('track', 'track', 'delay'), effectType: 'multi-tap-delay',
		settings: { ...next, delayType: 1 },
	});
	for (const params of [{ ...next, time: .2 }, { ...next, pitchShift: -1.5 }]) {
		const changed = withDelay(params);
		assert.equal(tracktionLiveRackChange(snapshot(after), snapshot(changed), changed), null);
	}
});

test('updates all Bass and Treble controls on one running insert', () => {
	function withTone(params: Readonly<Record<string, unknown>>, muted = false) {
		const effects = [{ id: 'tone', type: 'audacity-bass-treble', params, enabled: true }];
		return createSoundscaperProject({ ...project, tracks: project.tracks.map(track => ({ ...track, effects, mute: muted })) });
	}
	const before = withTone({});
	const params = { bassDb: -13.4, trebleDb: 9.8, volumeDb: 3.7 };
	const edited = withTone(params);
	assert.deepEqual(tracktionLiveRackChange(snapshot(before), snapshot(edited), edited), {
		kind: 'setRackEffectSettings', rackId: tracktionRackEffectId('track', 'track', 'tone'),
		effectType: 'audacity-bass-treble', settings: params,
	});
	const mixed = withTone(params, true);
	assert.equal(tracktionLiveRackChange(snapshot(before), snapshot(mixed), mixed), null);
});

test('updates saved Limiter ceiling and release in place and rebuilds for lookahead', () => {
	function withLimiter(params: Readonly<Record<string, unknown>>) {
		const effects = [{ id: 'limiter', type: 'limiter', params, enabled: true }];
		return createSoundscaperProject({ ...project, master: { ...project.master, effects } });
	}
	const before = withLimiter({ lookahead: .1 });
	const settings = { ceiling: -11.3, release: .121, lookahead: .1 };
	const edited = withLimiter(settings);
	assert.deepEqual(tracktionLiveRackChange(snapshot(before), snapshot(edited), edited), {
		kind: 'setRackEffectSettings', rackId: tracktionRackEffectId('master', null, 'limiter'), effectType: 'limiter', settings,
	});
	const changedDelay = withLimiter({ ...settings, lookahead: .02 });
	assert.equal(tracktionLiveRackChange(snapshot(edited), snapshot(changedDelay), changedDelay), null);
});

test('updates Compressor makeup on the playing Edit while preserving an authored threshold curve', () => {
	function withCompressor(makeupGain: number, threshold: number) {
		const effects = [{ id: 'compressor', type: 'compressor', params: { makeupGain }, enabled: true }];
		return createSoundscaperProject({ ...project, tracks: project.tracks.map(track => ({ ...track, effects })),
			automationLanes: [{ id: 'threshold', address: { kind: 'effect', strip: { kind: 'track', id: 'track' },
				effectId: 'compressor', parameterId: 'threshold' }, timebase: 'absolute-samples',
				points: [{ id: 'point', position: 0, value: threshold }], segments: [] }],
		});
	}
	const before = withCompressor(0, -30);
	const edited = withCompressor(-12, -30);
	assert.deepEqual(tracktionLiveRackChange(snapshot(before), snapshot(edited), edited), {
		kind: 'setRackEffectSettings', rackId: tracktionRackEffectId('track', 'track', 'compressor'), effectType: 'compressor',
		settings: { threshold: -24, knee: 30, ratio: 4, attack: .003, release: .25, makeupGain: -12 },
	});
	const changedCurve = withCompressor(-12, -18);
	assert.equal(tracktionLiveRackChange(snapshot(before), snapshot(changedCurve), changedCurve), null);
});

test('preserves the Reverb tail across pre-delay edits that resolve to the same sample', () => {
	function withReverb(preDelay: number) {
		const effects = [{ id: 'reverb', type: 'audacity-reverb', enabled: true, params: { preDelay } }];
		return createSoundscaperProject({ ...project, master: { ...project.master, effects } });
	}
	const before = withReverb(10);
	const edited = withReverb(10.01);
	assert.deepEqual(tracktionLiveRackChange(snapshot(before), snapshot(edited), edited), {
		kind: 'setRackEffectSettings', rackId: tracktionRackEffectId('master', null, 'reverb'), effectType: 'audacity-reverb',
		settings: { roomSize: 75, preDelay: 10.01, reverberance: 50, damping: 50, toneLow: 100, toneHigh: 100,
			wetGainDb: -1, dryGainDb: -1, stereoWidth: 100, wetOnly: 0 },
	});
	const moved = withReverb(10.02);
	assert.equal(tracktionLiveRackChange(snapshot(edited), snapshot(moved), moved), null);
});

test('changes convolution Reverb mix without rebuilding its impulse response', () => {
	function withRoom(mix: number, decay = 2, preDelay = .01) {
		const effects = [{ id: 'room', type: 'reverb', enabled: true, params: { mix, decay, preDelay } }];
		return createSoundscaperProject({ ...project, master: { ...project.master, effects } });
	}
	const before = snapshot(withRoom(.2));
	const edited = withRoom(.85);
	assert.deepEqual(tracktionLiveRackChange(before, snapshot(edited), edited), {
		kind: 'setRackEffectSettings', rackId: tracktionRackEffectId('master', null, 'room'), effectType: 'reverb',
		settings: { mix: .85, decay: 2, preDelay: .01 },
	});
	for (const next of [withRoom(0), withRoom(.85, 3), withRoom(.85, 2, .02)]) {
		assert.equal(tracktionLiveRackChange(before, snapshot(next), next), null);
	}
});

test('keeps the Click Removal window queued when active settings change', () => {
	function withRepair(threshold = 200, maximumWidth = 20) {
		const effects = [{ id: 'repair', type: 'audacity-click-removal', enabled: true, params: { threshold, maximumWidth } }];
		return createSoundscaperProject({ ...project, master: { ...project.master, effects } });
	}
	const before = snapshot(withRepair());
	const changed = withRepair(211, 27);
	assert.deepEqual(tracktionLiveRackChange(before, snapshot(changed), changed), {
		kind: 'setRackEffectSettings', rackId: tracktionRackEffectId('master', null, 'repair'), effectType: 'audacity-click-removal',
		settings: { threshold: 211, maximumWidth: 27 },
	});
	for (const bypassed of [withRepair(0), withRepair(200, 0)]) {
		assert.equal(tracktionLiveRackChange(before, snapshot(bypassed), bypassed), null);
	}
});

test('sends all Graphic EQ bands to the active insert and rebuilds for a different FIR length', () => {
	function withEq(gain: number, filterLength = 8191) {
		const gains = Array.from({ length: 31 }, (_, index) => index === 17 ? gain : 0);
		const effects = [{ id: 'graphic', type: 'audacity-graphic-eq', enabled: true,
			params: { gains, filterLength, interpolation: 'cosine' } }];
		return createSoundscaperProject({ ...project, master: { ...project.master, effects } });
	}
	const before = snapshot(withEq(0));
	const after = withEq(5);
	const change = tracktionLiveRackChange(before, snapshot(after), after);
	assert.equal(change?.kind, 'setRackEffectSettings');
	if (change?.kind !== 'setRackEffectSettings') throw new Error('Expected a live Graphic EQ settings update');
	assert.equal(change.rackId, tracktionRackEffectId('master', null, 'graphic'));
	assert.equal(change.effectType, 'audacity-graphic-eq');
	assert.equal(change.settings.filterLength, 8191);
	assert.equal(change.settings.interpolation, 1);
	assert.equal(change.settings.band17, 5);
	assert.equal(Object.keys(change.settings).length, 33);
	const resized = withEq(5, 2049);
	assert.equal(tracktionLiveRackChange(snapshot(after), snapshot(resized), resized), null);
});

test('keeps a Filter Curve EQ live when its points and frequency scale change', () => {
	function withEq(points: readonly { frequency: number; gain: number }[], linearFrequencyScale: boolean) {
		const effects = [{ id: 'curve', type: 'audacity-filter-curve-eq', enabled: true,
			params: { points, linearFrequencyScale, filterLength: 2049 } }];
		return createSoundscaperProject({ ...project, master: { ...project.master, effects } });
	}
	const before = snapshot(withEq([{ frequency: 155, gain: 4 }], false));
	const after = withEq([{ frequency: 2100, gain: -5 }, { frequency: 16, gain: 14 }], true);
	assert.deepEqual(tracktionLiveRackChange(before, snapshot(after), after), {
		kind: 'setRackEffectSettings', rackId: tracktionRackEffectId('master', null, 'curve'), effectType: 'audacity-filter-curve-eq',
		settings: { pointCount: 2, linearFrequencyScale: 1, filterLength: 2049, frequency0: 16, gain0: 14, frequency1: 2100, gain1: -5 },
	});
});

test('reads the Filter Curve EQ point count without invoking accessors', () => {
	const settings = { filterLength: 2049, linearFrequencyScale: 1, get pointCount() { throw new Error('Executed accessor'); } };
	assert.throws(() => readTracktionRackSettings('audacity-filter-curve-eq', settings), /pointCount must be an enumerable own data property/u);
});

test('keeps the underlying rack controls callable after installing the Tracktion controls', () => {
	const engine = { configureRackEffect: () => 8 };
	const send = () => { throw new Error('A stopped editor has no live Tracktion insert'); };
	const configure = createTracktionRackSettingsControl(engine, send, () => null);
	Object.assign(engine, { configureRackEffect: configure });
	assert.equal(configure('track', 'track', 'gate', { stereoLink: 'independent' }), 8);
});

test('a rack commit shares the preview acknowledgment and retries failed or superseded settings', async () => {
	const request = { kind: 'setRackEffectSettings', effectType: 'audacity-reverb', rackId: 'rack', sessionId: 'session',
		settings: { preDelay: 10.01 } } as const;
	let sent = 0;
	const acknowledgement = deferred<void>();
	const updates = createTracktionRackSettingsSender(async () => {
		if (++sent === 1) await acknowledgement.promise;
	});
	const preview = updates.send(request);
	const commit = updates.send({ ...request, settings: { ...request.settings } });
	assert.equal(commit, preview);
	assert.equal(sent, 1);
	acknowledgement.reject(new Error('Rejected preview'));
	await assert.rejects(commit, /Rejected preview/u);
	await updates.send(request);
	await updates.send(request);
	assert.equal(sent, 2);
	await updates.send({ ...request, settings: { preDelay: 10.02 } });
	await updates.send(request);
	assert.equal(sent, 4);
	updates.clear();
	await updates.send(request);
	assert.equal(sent, 5);
});

test('only changes Classic Filters and Phaser settings in place when their topology is stable', () => {
	function withFilter(type: string, params: Readonly<Record<string, unknown>>) {
		const effects = [{ id: 'filter', type, params, enabled: true }];
		return createSoundscaperProject({ ...project, tracks: project.tracks.map(track => ({ ...track, effects })) });
	}
	const classic = withFilter('audacity-classic-filters', { family: 'chebyshev-ii', direction: 'highpass', order: 7 });
	const changed = withFilter('audacity-classic-filters', { family: 'chebyshev-ii', direction: 'highpass', order: 7, cutoffHz: 440 });
	assert.deepEqual(tracktionLiveRackChange(snapshot(classic), snapshot(changed), changed), {
		kind: 'setRackEffectSettings', rackId: tracktionRackEffectId('track', 'track', 'filter'), effectType: 'audacity-classic-filters',
		settings: { family: 2, direction: 1, order: 7, cutoffHz: 440, passbandRippleDb: 1, stopbandAttenuationDb: 30 },
	});
	const differentFamily = withFilter('audacity-classic-filters', { family: 'chebyshev-i', direction: 'highpass', order: 7 });
	assert.equal(tracktionLiveRackChange(snapshot(changed), snapshot(differentFamily), differentFamily), null);

	const phaser = withFilter('audacity-phaser', { stages: 8 });
	const faster = withFilter('audacity-phaser', { stages: 8, frequency: 2.1 });
	assert.equal(tracktionLiveRackChange(snapshot(phaser), snapshot(faster), faster)?.kind, 'setRackEffectSettings');
	const deeper = withFilter('audacity-phaser', { stages: 10, frequency: 2.1 });
	assert.equal(tracktionLiveRackChange(snapshot(faster), snapshot(deeper), deeper), null);
});
