/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProjectRuntimeSelection } from '../src/soundscaper/editor-project-runtime-selection.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { COPY, createAudioEditorController, createMemoryEngine } from './helpers/audio-editor-controller-harness.js';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

type ControllerOptions = NonNullable<Parameters<typeof createAudioEditorController>[1]>;

for (const damage of ['unrelated-metadata-disabled', 'unrelated-metadata-enabled', 'loop-enabled', 'reversed-range', 'unsafe-range'] as const) {
	void test(`Archive Recover Copy reopens an authored transport loop after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const recipient = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); });
		const pcm = createFixtureSamples(1_024, (index) => ((index * 17) % 97 - 48) / 64);
		const source = createAudioSource({ id: 'rehearsal', frameCount: pcm.length, sampleRate: 48_000, channelCount: 1 });
		const clip = createAudioClip({ id: 'rehearsal-clip', sourceId: source.id, durationFrames: pcm.length });
		const track = createAudioTrack({ id: 'rehearsal-track', clipIds: [clip.id] });
		const loop = { enabled: damage === 'unrelated-metadata-enabled', startFrame: 77, endFrame: 213 };
		const alternate = { startFrame: 638, endFrame: 942 };
		const project = createSoundscaperProject({ id: 'recover-loop-range', sources: [source], clips: [clip], tracks: [track], loop,
			selection: { ...alternate, trackIds: [track.id] } });
		const writer = await sender.beginSourceWrite(source.storageKey, source);
		await writer.write([pcm]);
		await writer.commit();
		const native = createSoundscaperScapeNativeRuntime();
		const exported = await native.exportScapeProject(project, sender);
		assert.ok(exported.blob);
		const archive = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as Record<string, unknown>;
			if (damage.startsWith('unrelated-metadata')) raw.metadata = { damaged: true };
			else raw.loop = { ...loop, enabled: 'paused', ...(damage === 'reversed-range' ? { endFrame: 10 } : {}),
				...(damage === 'unsafe-range' ? { endFrame: Number.MAX_SAFE_INTEGER + 1 } : {}) };
		});
		const runtime = createSoundscaperProjectRuntimeSelection();
		const controller = createAudioEditorController(null, { headless: true, productId: 'soundscaper', locale: 'en', copy: COPY,
			store: recipient, projectRuntime: runtime, sessionController: runtime.createSessionController(), scapeProjectRuntime: native,
			engine: createMemoryEngine() as unknown as ControllerOptions['engine'],
		});
		context.after(async () => { await controller.dispose(); });
		await controller.ready;
		const result = await controller.actions.project.openScapeFile(new File([archive], 'Rehearsal.sscape'), request => {
			assert.equal(request.kind, 'recovery');
			return 'copy';
		});
		assert.ok(result && typeof result === 'object' && 'project' in result);
		const changes: unknown = Reflect.get(result, 'recoveryChanges');
		assert.ok(Array.isArray(changes));
		const reports = (changes as readonly ProjectRecoveryChange[]).filter(({ path }) => path === 'loop.enabled');
		const active = controller.project;
		assert.ok(validateSoundscaperProject(active));
		assert.notEqual(active.id, project.id);
		const reopened: unknown = await recipient.loadProject(active.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.deepEqual(active.loop, reopened.loop);
		assert.deepEqual(active.selection, project.selection);
		assert.deepEqual(reopened.clips, project.clips);
		const media = reopened.sources[0];
		assert.ok(media?.kind === 'audio');
		const stored: number[] = [];
		for await (const chunk of recipient.readSourceChunks(media.storageKey)) stored.push(...chunk.channels[0]!);
		assert.deepEqual(stored, [...pcm]);
		if (loop.enabled) {
			await controller.actions.transport.toggleLoop();
			const stopped = controller.project;
			assert.ok(validateSoundscaperProject(stopped));
			assert.deepEqual(stopped.loop, { ...loop, enabled: false });
		}
		await controller.actions.transport.toggleLoop();
		const playing = controller.project;
		assert.ok(validateSoundscaperProject(playing));
		const invalidBounds = damage === 'reversed-range' || damage === 'unsafe-range';
		const expected = invalidBounds ? alternate : { startFrame: loop.startFrame, endFrame: loop.endFrame };
		controller.actions.transport.selectionToLoop();
		const selected = controller.project;
		assert.ok(validateSoundscaperProject(selected));
	assert.deepEqual([selected.selection.startFrame, selected.selection.endFrame], [playing.loop.startFrame, playing.loop.endFrame]);
	assert.deepEqual(playing.loop, { enabled: true, ...expected });
		assert.deepEqual([selected.selection.startFrame, selected.selection.endFrame], [expected.startFrame, expected.endFrame]);
		assert.deepEqual(reopened.loop, invalidBounds ? { enabled: false, startFrame: 0, endFrame: 0 } : loop);
		assert.deepEqual(reports.map(({ path, reasonCode }) => [path, reasonCode]), damage === 'loop-enabled' ? [['loop.enabled', 'data-reset']] : []);
	});
}
