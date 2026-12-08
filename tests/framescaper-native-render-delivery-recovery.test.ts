/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { runFramescaperNativeCarrierRegeneration } from '../src/common/editor/ui/framescaper-native-project-actions.ts';
import { FRAMESCAPER_NATIVE_MEDIA_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-domain-runtime-profile.ts';
import { createFramescaperNativeRenderQueueActionRuntimeNativeMedia as createRuntime } from '../src/framescaper/editor-native-render-queue-action.ts';
import { createFramescaperNativeRenderPlanAuthorityNativeMedia } from '../src/framescaper/editor-native-render-plan-authority.ts';
import { createFramescaperProjectNativeMedia } from '../src/framescaper/editor-project-native-media.ts';
import { createFramescaperProjectUnifiedExactRenderPlanNativeMedia } from '../src/framescaper/editor-project-unified-render-plan-native-media.ts';
import { GRANT, STAGE, JOB, options, silentCarrierProject, projection, pausedRow, liveServices, producer, owner,
	install, enqueue, type Data,
} from './helpers/framescaper-native-render-queue-fixture.ts';

const WEBM = { kind: 'encoded-webm', codec: 'vp9', quality: 'high' } as const;

test('native encoded delivery retains the primary programme audio after the final picture', () => {
	const input = options(false);
	const audio = (input.clips as Data[]).find(({ kind }) => kind === 'audio')!;
	audio.timelineStartFrame = 36_000;
	const project = createFramescaperProjectNativeMedia(PROFILE, input as never);
	const authority = createFramescaperNativeRenderPlanAuthorityNativeMedia(project, WEBM);
	const plan = createFramescaperProjectUnifiedExactRenderPlanNativeMedia(PROFILE, project, authority, WEBM);
	assert.equal(plan.timebase.sampleDuration, 84_000);
	assert.equal(plan.codecs.audio, 'libopus');
	assert.equal(createFramescaperNativeRenderPlanAuthorityNativeMedia(project, WEBM, 48_000).sampleDuration, 48_000);
	assert.throws(() => createFramescaperNativeRenderPlanAuthorityNativeMedia(project, WEBM, 60_000), /saved native render range/u);
	const png = { kind: 'image-sequence', format: 'png', frameRate: { num: 24, den: 1 }, preserveAlpha: true } as const;
	assert.equal(createFramescaperNativeRenderPlanAuthorityNativeMedia(project, png).sampleDuration, 48_000);
});

test('native delivery refuses to drop a placed subsequence inside otherwise renderable picture', () => {
	const input = options(true);
	const tracks = input.tracks as Data[];
	const clips = input.clips as Data[];
	const sequences = input.sequences as Data[];
	clips.push({ ...clips[0], id: 'nested-picture', sequenceId: 'child-sequence' });
	tracks.push({ ...tracks[0], id: 'nested-track', clipIds: ['nested-picture'] });
	sequences.push({ id: 'child-sequence', rate: { num: 10, den: 1 }, trackIds: ['nested-track'] });
	input.subsequences = [{ id: 'nested-shot', sequenceId: 'main-sequence', sourceSequenceId: 'child-sequence',
		sequenceStartFrame: 2, sequenceFrameCount: 6, sourceInFrame: 0, sourceFrameCount: 6 }];
	const project = createFramescaperProjectNativeMedia(PROFILE, input as never);
	assert.throws(() => createFramescaperNativeRenderPlanAuthorityNativeMedia(project, WEBM), /nested sequences/iu);
});

test('regeneration restores the durable VP9 quality and authorized destination of the selected job', async (context) => {
	const project = silentCarrierProject();
	const queue: Data[] = [];
	const admissions: Data[] = [];
	const stages: Data[] = [];
	let pickedFolders = 0;
	install(context, liveServices({
		snapshot: async () => projection(queue),
		selectRoot: async () => { pickedFolders += 1; return { grantId: GRANT, displayName: 'Exports', revoked: false }; },
		stageLiveRenderInputs: async (request: Data) => {
			stages.push(request);
			return { stageId: STAGE, carrierByteLength: request.carrierByteLength, scratchByteLength: 4 };
		},
		enqueue: async (request: Data) => { admissions.push(request); return {}; },
		carrierRecoveryDelivery: async ({ jobId }: Data) => {
			assert.equal(jobId, JOB);
			return { quality: 'high', sampleDuration: 48_000, planFingerprint: admissions[0]!.planFingerprint,
				projectRevision: project.revision, rootGrantId: GRANT };
		},
	}));
	const runtime = createRuntime(PROFILE, owner(project, producer()) as never);
	await enqueue(runtime, WEBM);
	const row = pausedRow(project, { relativeDestination: admissions[0]!.relativeDestination });
	queue.push(row, { ...row, jobId: STAGE });
	await runFramescaperNativeCarrierRegeneration(runtime, JOB);
	assert.equal(admissions[1]?.planFingerprint, admissions[0]?.planFingerprint);
	assert.equal(admissions[1]?.rootGrantId, GRANT);
	assert.equal(stages[1]?.restartJobId, JOB);
	assert.equal(pickedFolders, 1);
});
