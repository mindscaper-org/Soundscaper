/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateAutomationLaneAtFrameV21, type AutomationLaneV21 } from '../src/common/editor/automation-lane-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody, independentlyHashPcm } from './helpers/audio-render-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const VOICE = createFixtureSamples(384, (frame) => frame === 0 ? -0 : 0.25);
const GUIDE = createFixtureSamples(128, (frame) => frame === 0 ? -0 : 0.5);

for (const damage of ['unrelated-metadata', 'missing-discrete-segments', 'missing-singleton-segments', 'missing-continuous-segments',
	'explicit-null-segments', 'invalid-point', 'duplicate-point', 'duplicate-lane', 'duplicate-address', 'missing-target'] as const) {
	void test(`A real Recover Copy keeps uniquely determined automation after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); });
		const { archive, store, controller, render } = await audioRenderCustody(context);
		const sources = ([['voice', VOICE], ['guide', GUIDE]] as const).map(([id, pcm]) => createAudioSource({
			id, sampleRate: SAMPLE_RATE, frameCount: pcm.length, channelCount: 1, contentSha256: independentlyHashPcm([pcm]),
		}));
		const [voice, guide] = sources;
		assert.ok(voice && guide);
		for (const [source, pcm] of [[voice, VOICE], [guide, GUIDE]] as const) {
			const writer = await sender.beginSourceWrite(source.storageKey, source);
			await writer.write([pcm]);
			await writer.commit();
		}
		const voiceClip = createAudioClip({ id: 'voice-clip', sourceId: voice.id, durationFrames: VOICE.length });
		const guideClip = createAudioClip({ id: 'guide-clip', sourceId: guide.id, timelineStartFrame: 512, durationFrames: GUIDE.length });
		const tracks = [createAudioTrack({ id: 'voice-track', clipIds: [voiceClip.id] }), createAudioTrack({ id: 'guide-track', clipIds: [guideClip.id] })];
		const strip = { kind: 'track', id: 'voice-track' } as const;
		const singleton = damage === 'missing-singleton-segments';
		const continuous = damage === 'missing-continuous-segments';
		const lane: AutomationLaneV21 = {
			id: 'voice-automation', address: { kind: 'strip', strip, parameterId: singleton || continuous ? 'gain' : 'mute' },
			timebase: 'absolute-samples', points: singleton ? [{ id: 'fixed-gain', position: 0, value: 0.25 }] : [
				{ id: 'lead-in', position: 0, value: 0 }, { id: 'break', position: 96, value: 1 }, { id: 'return', position: 192, value: 0 },
			], segments: singleton ? [] : [{ kind: 'hold' }, { kind: continuous ? 'eased' : 'hold' }],
		};
		const guideLane: AutomationLaneV21 = {
			id: 'guide-level', address: { kind: 'strip', strip: { kind: 'track', id: 'guide-track' }, parameterId: 'gain' },
			timebase: 'absolute-samples', points: [{ id: 'guide-gain', position: 0, value: 0.5 }], segments: [],
		};
		const competitor: AutomationLaneV21 = { ...lane, id: damage === 'duplicate-lane' ? lane.id : 'competing-automation',
			address: damage === 'duplicate-lane' ? { kind: 'strip', strip, parameterId: 'pan' } : lane.address,
			points: [{ id: 'competing-point', position: 0, value: 0 }], segments: [] };
		const project = createSoundscaperProject({ id: 'recover-missing-automation-segments', sampleRate: SAMPLE_RATE,
			sources, clips: [voiceClip, guideClip], tracks, automationLanes: [lane, guideLane] });
		const exported = await archive.exportScapeProject(project, sender);
		assert.ok(exported.blob);
		const conflicts = damage === 'duplicate-lane' || damage === 'duplicate-address';
		const input = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { metadata: Record<string, unknown>;
				automationLanes: { segments?: unknown; address: unknown; points: Record<string, unknown>[] }[] };
			const target = raw.automationLanes[0]!;
			if (damage === 'unrelated-metadata') raw.metadata.year = 2026;
			else if (damage === 'explicit-null-segments') target.segments = null;
			else {
				delete target.segments;
				if (damage === 'invalid-point') target.points[1]!.value = 2;
				if (damage === 'duplicate-point') target.points[1]!.id = target.points[0]!.id;
				if (damage === 'missing-target') target.address = { kind: 'strip', strip: { kind: 'track', id: 'missing' }, parameterId: 'mute' };
				if (conflicts) raw.automationLanes.push({ ...competitor, points: competitor.points.map(point => ({ ...point })) });
			}
		});
		const result = await archive.importScapeProject(input, store, { recover: true });
		const reopened: unknown = await store.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		const repaired = damage === 'missing-discrete-segments' || singleton;
		const keepsLane = repaired || damage === 'unrelated-metadata';
		assert.deepEqual(reopened.automationLanes, keepsLane ? [lane, guideLane] : conflicts ? [guideLane, competitor] : [guideLane]);
		assert.deepEqual(reopened.sources, project.sources);
		assert.deepEqual(reopened.clips, project.clips);
		assertPcmChannelsEqual(await readCustodyPcm(store, voice), [VOICE]);
		assertPcmChannelsEqual(await readCustodyPcm(store, guide), [GUIDE]);
		const repairs = (result.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(change => change.path.endsWith('.segments')) ?? [];
		assert.deepEqual(repairs.map(({ path, reasonCode }) => [path, reasonCode]), repaired ? [['automationLanes[0].segments', 'data-reset']] : []);
		if (keepsLane) {
			const restored = reopened.automationLanes[0];
			assert.ok(restored);
			assert.deepEqual([30, 144, 240].map(frame => evaluateAutomationLaneAtFrameV21(restored, frame, { sampleRate: SAMPLE_RATE })),
				singleton ? [0.25, 0.25, 0.25] : [0, 1, 0]);
			await controller.actions.project.open(reopened);
			const output = await render(640);
			for (const channel of output) {
				assert.ok(channel[560]! > 0.1, 'the independent guide retains its audible level');
				if (singleton) assert.ok(channel[144]! > 0.02 && channel[144]! < 0.08, 'the fixed gain remains audible at its authored level');
				else {
					assert.ok(channel[30]! > 0.1 && channel[240]! > 0.1, 'the voice plays before and after the authored break');
					assert.equal(channel[144], 0, 'the authored mute gate still silences the saved break');
				}
			}
		}
	});
}
