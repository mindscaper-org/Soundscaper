/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createEffect } from '../src/common/editor/effects.js';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperAutomationControllerBinding, resolveSoundscaperAutomationTarget } from '../src/soundscaper/editor-automation-controller.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { validateSoundscaperProject } from '../src/soundscaper/editor-project-validation.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

void test('resolve a track effect lane from its owner without rereading its rack', () => {
	const effectId = 'local-highpass';
	const guide = createEffect('highpass', { id: effectId, params: { frequency: 800, q: 1 } });
	const voice = createEffect('highpass', { id: effectId, params: { frequency: 1_800, q: 1 } });
	const unrelated = createFixtureArray(128, (index) => createAudioTrack({ id: `guide-${String(index)}`,
		effects: [guide] }));
	const track = createAudioTrack({ id: 'voice', effects: [voice], locked: true });
	const project = createSoundscaperProject({ id: 'resolve-automation-effect-owner', tracks: [...unrelated, track],
		automationLanes: [{ id: 'voice-cutoff', timebase: 'absolute-samples',
			address: { kind: 'effect', strip: { kind: 'track', id: track.id }, effectId, parameterId: 'frequency' },
			points: [{ id: 'opening', position: 0, value: 1_000 }], segments: [],
		}],
	});
	const expected = resolveSoundscaperAutomationTarget(project, 'voice-cutoff');
	assert.equal(expected?.controlValue, 1_800);
	assert.equal(expected?.locked, true);
	let unrelatedIdReads = 0;
	const observed = { ...project, tracks: project.tracks.map(item => item.id === track.id ? item : new Proxy(item, {
		get(target, property, receiver) {
			if (property === 'id') unrelatedIdReads += 1;
			return Reflect.get(target, property, receiver);
		},
	})) };
	assert.deepEqual(resolveSoundscaperAutomationTarget(observed, 'voice-cutoff', candidate => {
		assert.equal(candidate, observed);
		return validateSoundscaperProject(project);
	}), expected);
	assert.equal(unrelatedIdReads, unrelated.length);
});

void test('reopened Touch arming reads the selected strip once for its control and lock', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store } = fixture;
	const sampleRate = 48_000;
	const effectId = 'local-highpass';
	const source = createAudioSource({ id: 'voice-source', sampleRate, frameCount: sampleRate * 2, channelCount: 1 });
	const clip = createAudioClip({ id: 'voice-clip', sourceId: source.id, durationFrames: source.frameCount });
	const guideFilter = createEffect('highpass', { id: effectId, params: { frequency: 800, q: 1 } });
	const guideTracks = createFixtureArray(64, (index) => createAudioTrack({ id: `guide-${String(index)}`,
		effects: [guideFilter] }));
	const voice = createAudioTrack({ id: 'voice', clipIds: [clip.id], gain: 0.75,
		effects: [createEffect('highpass', { id: effectId, params: { frequency: 1_800, q: 1 } })] });
	const strip = { kind: 'track', id: voice.id } as const;
	const project = createSoundscaperProject({ id: 'touch-owner-scope', sampleRate,
		sources: [source], clips: [clip], tracks: [...guideTracks, voice], automationLanes: [
			{ id: 'voice-gain', timebase: 'absolute-samples', address: { kind: 'strip', strip, parameterId: 'gain' },
				points: [{ id: 'gain-opening', position: 0, value: 0.5 }], segments: [] },
			{ id: 'voice-cutoff', timebase: 'absolute-samples', address: { kind: 'effect', strip, effectId, parameterId: 'frequency' },
				points: [{ id: 'cutoff-opening', position: 0, value: 1_200 }], segments: [] },
		],
	});
	const pcm = createFixtureSamples(source.frameCount, (frame) => frame === 0 ? -0 : (frame % 23 - 9) / 64);
	await fixture.open(project, new Map([[source.id, [pcm]]]));
	const opening = clipboardProject(controller.project);
	const binding = createSoundscaperAutomationControllerBinding(controller);
	try {
		await controller.actions.transport.playPause();
		assert.equal(controller.engine.getState().state, 'playing');
		const find = Array.prototype.find;
		const findDescriptor = Object.getOwnPropertyDescriptor(Array.prototype, 'find');
		assert.ok(findDescriptor);
		let unrelatedVisits = 0;
		Object.defineProperty(Array.prototype, 'find', { ...findDescriptor, value(this: readonly unknown[],
			predicate: (value: unknown, index: number, items: readonly unknown[]) => unknown, receiver?: unknown): unknown {
			const first = this[0];
			const stack = first && typeof first === 'object' && 'id' in first && first.id === guideTracks[0]!.id
				&& this.length === guideTracks.length + 1 ? new Error().stack ?? '' : '';
			if (stack.includes('at stripRecord') || stack.includes('at addressLocked')) {
				return Reflect.apply(find, this, [(value: unknown, index: number, items: readonly unknown[]) => {
					if (index < guideTracks.length) unrelatedVisits++;
					return predicate.call(receiver, value, index, items);
				}]);
			}
			return Reflect.apply(find, this, [predicate, receiver]);
		} });
		try {
			binding.actions.setMode('touch', 'voice-gain');
			binding.actions.setMode('touch', 'voice-cutoff');
		} finally { Object.defineProperty(Array.prototype, 'find', findDescriptor); }
		assert.equal(binding.actions.getSnapshot().laneId, 'voice-cutoff');
		const gesture = binding.actions.beginGesture('voice-cutoff');
		const compareFrame = controller.engine.getPositionFrames() + 512;
		binding.actions.previewGesture(gesture, 2_400, compareFrame);
		binding.actions.releaseGesture(gesture, 3_000, compareFrame + 512);
		const committed = clipboardProject(controller.project);
		assert.deepEqual(committed.automationLanes[0], opening.automationLanes[0]);
		assert.equal(committed.automationLanes[1]?.points.find(point => point.position === compareFrame + 512)?.value, 3_000);
		assert.deepEqual(committed.tracks, opening.tracks);
		await controller.actions.track.update(voice.id, { locked: true });
		assert.throws(() => binding.actions.setMode('touch', 'voice-cutoff'), /locked/iu);
		assert.throws(() => binding.actions.setMode('touch', 'voice-gain'), /locked/iu);
		assert.deepEqual(clipboardProject(controller.project).automationLanes, committed.automationLanes);
		assertPcmChannelsEqual(await readCustodyPcm(store, source), [pcm], 'stored voice PCM after Touch');
		assert.equal(unrelatedVisits, 2 * guideTracks.length);
	} finally {
		binding.dispose();
		await controller.actions.transport.stop();
	}
});
