/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateAutomationLaneAtFrameV21, type AutomationLaneV21 } from '../src/common/editor/automation-lane-v21.ts';
import type { InterpolationShape } from '../src/common/editor/interpolation-curve.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

for (const damage of ['unrelated-metadata', 'continuous', 'discrete'] as const) {
	void test(`A real Recover Copy only rechecks unproven automation segments after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const recipient = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); await recipient.close(); });
		const runtime = createSoundscaperScapeNativeRuntime();
		const sampleRate = 48_000;
		const pointCount = 257;
		const stride = 8;
		const pcm = createFixtureSamples(pointCount * stride, (index) => index === 0 ? -0 : (index % 17 - 8) / 16);
		const source = createAudioSource({ id: 'authored-dialogue', frameCount: pcm.length, sampleRate, channelCount: 1 });
		const clip = createAudioClip({ id: 'dialogue-clip', sourceId: source.id, durationFrames: pcm.length });
		const track = createAudioTrack({ id: 'dialogue-track', clipIds: [clip.id] });
		const writer = await sender.beginSourceWrite(source.storageKey, source);
		await writer.write([pcm]); await writer.commit();
		const strip = { kind: 'track', id: track.id } as const;
		const discrete = damage === 'discrete';
		const fallback: InterpolationShape = { kind: discrete ? 'hold' : 'linear' };
		const keepBezier = 221;
		const replaceShape = 64;
		const replaceControl = 203;
		const at = (index: number) => index * stride;
		const lane: AutomationLaneV21 = {
			id: 'dialogue-level', address: { kind: 'strip', strip, parameterId: discrete ? 'mute' : 'gain' }, timebase: 'absolute-samples',
			points: createFixtureArray(pointCount, (index) => ({ id: `spoken-${String(index)}`,
				position: at(index), value: index % 2 })),
			segments: Array.from({ length: pointCount - 1 }, (_, index): InterpolationShape => {
				if (discrete) return fallback;
				if (index === keepBezier) return { kind: 'bezier',
					control1: { position: { num: at(index) + 2, den: 1 }, value: 0.875 },
					control2: { position: { num: at(index) + 6, den: 1 }, value: 0.5 },
				};
				if (index !== replaceShape && index !== replaceControl) {
					if (index % 3 === 1) return { kind: 'hold' };
					if (index % 3 === 2) return { kind: 'eased' };
				}
				return fallback;
			}),
		};
		const pan: AutomationLaneV21 = { id: 'independent-pan', address: { kind: 'strip', strip, parameterId: 'pan' },
			timebase: 'absolute-samples', points: [{ id: 'pan', position: 0, value: 0.125 }], segments: [] };
		const project = createSoundscaperProject({ id: 'recover-automation-curve-cost', sampleRate,
			sources: [source], clips: [clip], tracks: [track], automationLanes: [lane, pan],
		});
		const exported = await runtime.exportScapeProject(project, sender);
		assert.ok(exported.blob);
		const archive = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { automationLanes: { segments: Record<string, unknown>[] }[]; metadata: Record<string, unknown> };
			if (damage === 'unrelated-metadata') { raw.metadata.year = 2026; return; }
			const segments = raw.automationLanes[0]!.segments;
			segments[replaceShape] = { kind: discrete ? 'hold' : 'eased', unexpected: true };
			segments[replaceControl] = discrete ? { kind: 'linear' } : { kind: 'bezier',
				control1: { position: { num: at(replaceControl) - 1, den: 1 }, value: 0.5 },
				control2: { position: { num: at(replaceControl) + 6, den: 1 }, value: 0.75 },
			};
		});
		let admittedPairs = 0;
		const freeze = Object.freeze;
		const measured = context.mock.method(Object, 'freeze', <Value>(value: Value) => {
			if (value && typeof value === 'object' && 'id' in value && value.id === lane.id
				&& 'points' in value && Array.isArray(value.points) && value.points.length === 2
				&& 'segments' in value && Array.isArray(value.segments) && value.segments.length === 1) ++admittedPairs;
			return freeze(value);
		});
		const recovered = await runtime.importScapeProject(archive, recipient, { recover: true }).finally(() => { measured.mock.restore(); });
		const reopened: unknown = await recipient.loadProject(recovered.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(reopened.automationLanes, project.automationLanes);
		assert.deepEqual(reopened.clips, project.clips);
		assertPcmChannelsEqual(await readCustodyPcm(recipient, source), [pcm], 'the verified dialogue');
		for (const index of [7, 8, 9, replaceShape, replaceControl, keepBezier, 255]) {
			const frame = at(index) + 2;
			assert.equal(evaluateAutomationLaneAtFrameV21(reopened.automationLanes[0]!, frame, { sampleRate }),
				evaluateAutomationLaneAtFrameV21(project.automationLanes[0]!, frame, { sampleRate }));
		}
		const changes = (recovered.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(({ path }) => path.startsWith('automationLanes')) ?? [];
		assert.deepEqual(changes.map(({ path, reasonCode }) => [path, reasonCode]), damage === 'unrelated-metadata' ? [] :
			[replaceShape, replaceControl].map(index => [`automationLanes[0].segments[${String(index)}]`, 'data-reset']));
		context.diagnostic(`${String(admittedPairs)} individually normalized automation segment pairs`);
		assert.equal(admittedPairs, damage === 'continuous' ? 1 : 0);
	});
}
