/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { PROJECT_FEATURE_CAPABILITY_IDS } from '../src/common/editor/project-feature-capabilities.ts';
import { evaluateProjectFeatureRequirements } from '../src/common/editor/project-feature-requirements.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperProjectFeatureCompatibilityService } from '../src/soundscaper/editor-project-feature-compatibility.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';

const SAMPLE_RATE = 48_000;
const FRAMES = 64;
const TRACKS = 32;

void test('Scape Open with authored automation skips media indexing for the bypass-only compatibility report', async context => {
	const f = await audioRenderCustody(context);
	const source = createAudioSource({ id: 'report-audio', sampleRate: SAMPLE_RATE, frameCount: FRAMES, channelCount: 1 });
	const guide = createAudioSource({ id: 'report-guide', sampleRate: SAMPLE_RATE, frameCount: FRAMES, channelCount: 1 });
	const clips = Array.from({ length: TRACKS }, (_, index) => createAudioClip({
		id: `report-clip-${String(index)}`, sourceId: source.id, timelineStartFrame: index * 128, durationFrames: FRAMES,
	}));
	const guideClip = createAudioClip({ id: 'report-guide-clip', sourceId: guide.id, timelineStartFrame: TRACKS * 128, durationFrames: FRAMES });
	const tracks = [...clips, guideClip].map(({ id }, index) => createAudioTrack({ id: `report-track-${String(index)}`, clipIds: [id] }));
	const project = createSoundscaperProject({ id: 'bypass-feature-report', sampleRate: SAMPLE_RATE, sources: [source, guide],
		clips: [...clips, guideClip], tracks, automationLanes: [{
			id: 'master-level', address: { kind: 'strip', strip: { kind: 'master' }, parameterId: 'gain' },
			timebase: 'absolute-samples', points: [{ id: 'level-start', position: 0, value: 0.5 }], segments: [],
		}],
	});
	assert.deepEqual(project.featureRequirements.requirements.map(({ disposition, fallback }) => [disposition, fallback]), [['bypass', null]]);
	const capabilities = new Set([PROJECT_FEATURE_CAPABILITY_IDS.audioAutomation]);
	const report = evaluateProjectFeatureRequirements(project.featureRequirements, {
		knownFeatureIds: capabilities, availableFeatureIds: capabilities, sources: [],
	});
	const pcm = new Float32Array(FRAMES).fill(0.25);
	const guidePcm = Float32Array.from({ length: FRAMES }, (_, frame) => frame === 0 ? -0 : (frame % 23 - 9) / 64);
	const mediaIds = new Set([source.id, guide.id, guideClip.id, ...clips.map(({ id }) => id), ...tracks.map(({ id }) => id)]);
	const set = Map.prototype.set;
	let indexedMedia = 0;
	const observer = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
		if (typeof key === 'string' && mediaIds.has(key) && new Error().stack?.includes('at evaluateProjectFeatureRequirements')) indexedMedia++;
		return set.call(this, key, value);
	});
	try { await f.open(project, new Map([[source.id, [pcm]], [guide.id, [guidePcm]]])); }
	finally { observer.mock.restore(); }
	assert.deepEqual(f.controller.getSnapshot().featureRequirementsCompatibility, report);
	const reopened = clipboardProject(f.controller.project);
	assert.deepEqual(reopened.automationLanes, project.automationLanes);
	const mix = await f.render(TRACKS * 128 + FRAMES);
	assert.equal(mix[0]?.[16], Math.fround(0.25 * Math.SQRT1_2 * 0.5));
	assertPcmChannelsEqual(await readCustodyPcm(f.store, source), [pcm], 'exact source PCM');
	assertPcmChannelsEqual(await readCustodyPcm(f.store, guide), [guidePcm], 'independent signed-zero source PCM');
	const invalid = { ...reopened, sources: [...reopened.sources, reopened.sources[0]] };
	const compatibility = createSoundscaperProjectFeatureCompatibilityService();
	assert.throws(() => compatibility.evaluate(invalid), /unique|duplicate/iu);
	assert.equal(indexedMedia, 0, 'media records indexed while evaluating the compatibility report');
});
