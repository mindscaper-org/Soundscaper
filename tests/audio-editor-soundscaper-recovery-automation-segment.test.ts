/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateAutomationLaneAtFrameV21, type AutomationLaneV21 } from '../src/common/editor/automation-lane-v21.ts';
import { createEffect } from '../src/common/editor/effects.js';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProjectRecoveryActions } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

for (const damage of [
	'unrelated-metadata', 'broken-curve', 'discrete-curve', 'effect-range', 'duplicate-point', 'duplicate-lane', 'duplicate-address',
] as const) {
	void test(`Recover Copy reopens intact authored automation after ${damage}`, async context => {
		const store = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await store.close(); });
		const source = createAudioSource({ id: 'voice', frameCount: 400, sampleRate: 48_000, channelCount: 1 });
		const clip = createAudioClip({ id: 'voice-clip', sourceId: source.id, durationFrames: 400 });
		const compressor = createEffect('compressor', { id: 'dialogue-compressor', params: { threshold: -18 } });
		const track = createAudioTrack({ id: 'dialogue', clipIds: [clip.id], effects: [compressor] });
		const strip = { kind: 'track', id: track.id } as const;
		const pcm = createFixtureSamples(400, (index) => (index % 16 - 8) / 16);
		const writer = await store.beginSourceWrite(source.storageKey, source);
		await writer.write([pcm]);
		await writer.commit();
		const discrete = damage === 'discrete-curve';
		const effect = damage === 'effect-range';
		const values = effect ? [-36, -24, -12, -30] : discrete ? [0, 1, 0, 1] : [0.25, 0.75, 1.125, 0.5];
		const lanes: readonly AutomationLaneV21[] = [{
			id: 'dialogue-level', address: effect ? { kind: 'effect', strip, effectId: compressor.id, parameterId: 'threshold' }
				: { kind: 'strip', strip, parameterId: discrete ? 'mute' : 'gain' },
			timebase: 'absolute-samples', points: ['intro', 'rise', 'ending', 'fade'].map((id, index) => ({
				id, position: 100 * index, value: values[index]!,
			})), segments: discrete ? [{ kind: 'hold' }, { kind: 'hold' }, { kind: 'hold' }]
				: [{ kind: 'hold' }, { kind: 'eased' }, { kind: 'bezier',
					control1: { position: { num: 225, den: 1 }, value: effect ? -16 : 1 },
					control2: { position: { num: 275, den: 1 }, value: effect ? -25 : 0.625 },
				}],
		}, {
			id: 'dialogue-pan', address: { kind: 'strip', strip, parameterId: 'pan' },
			timebase: 'absolute-samples', points: [{ id: 'pan', position: 0, value: 0.125 }], segments: [],
		}];
		const project = createSoundscaperProject({ id: 'recover-automation-curve', sources: [source], clips: [clip], tracks: [track], automationLanes: lanes });
		const [level, pan] = project.automationLanes;
		assert.ok(level && pan);
		const badShape = effect ? { kind: 'bezier', control1: { position: { num: 125, den: 1 }, value: -500 },
			control2: { position: { num: 175, den: 1 }, value: -18 } } : { kind: 'invalid' };
		const broken = { ...level, segments: level.segments.map((shape, index) => index === 1 ? badShape : shape) };
		const conflictedPoints = { ...broken, points: level.points.map((point, index) => index === 2 ? { ...point, id: 'rise' } : point) };
		const duplicate = { ...level, id: damage === 'duplicate-address' ? 'competing-level' : level.id,
			address: damage === 'duplicate-lane' ? { kind: 'strip', strip, parameterId: 'mute' } : level.address,
			points: [{ id: 'competing-point', position: 120, value: 1 }], segments: [],
		};
		const hasDuplicate = damage === 'duplicate-address' || damage === 'duplicate-lane';
		const damaged = damage === 'unrelated-metadata' ? { ...project, metadata: { damaged: true } }
			: { ...project, automationLanes: [damage === 'duplicate-point' ? conflictedPoints : broken, pan, ...hasDuplicate ? [duplicate] : []] };
		await store.saveProject(project);
		assert.throws(() => validateSoundscaperProject(damaged));
		store.memory.projects.set(project.id, damaged);
		const recovery = createSoundscaperProjectRecoveryActions(store);
		const inspection = await recovery.inspect(project.id);
		assert.equal(inspection.candidates[0]?.status, 'repairable');
		const copy = await recovery.recover(inspection, 0);
		const reopened: unknown = await store.loadProject(copy.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(store.memory.projects.get(project.id), damaged);
		assert.deepEqual(reopened.sources, [source]);
		assert.deepEqual(reopened.clips, [clip]);
		const loadedPcm: number[] = [];
		for await (const chunk of store.readSourceChunks(source.storageKey)) loadedPcm.push(...chunk.channels[0]!);
		assert.deepEqual(loadedPcm, [...pcm]);
		const automationReports = copy.changes.filter(({ path }) => path.startsWith('automationLanes'));
		if (hasDuplicate || damage === 'duplicate-point') {
			assert.deepEqual(reopened.automationLanes, hasDuplicate ? [pan, duplicate] : [pan]);
			assert.deepEqual(automationReports.map(({ path }) => path), ['automationLanes[0]']);
			return;
		}
		const treated = damage !== 'unrelated-metadata';
		const segments = treated ? [level.segments[0], { kind: discrete ? 'hold' : 'linear' }, level.segments[2]] : level.segments;
		assert.deepEqual(reopened.automationLanes, [{ ...level, segments }, pan]);
		const [restored] = reopened.automationLanes;
		assert.ok(restored);
		for (const frame of [25, 50, 75, 225, 250, 275]) {
			const options = { sampleRate: 48_000 };
			assert.equal(evaluateAutomationLaneAtFrameV21(restored, frame, options), evaluateAutomationLaneAtFrameV21(level, frame, options));
		}
		assert.deepEqual(automationReports.map(({ path, reasonCode }) => [path, reasonCode]), treated
			? [['automationLanes[0].segments[1]', 'data-reset']] : []);
	});
}
