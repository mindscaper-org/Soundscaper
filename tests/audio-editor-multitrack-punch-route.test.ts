/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { RecordingControllerFactoryOptions } from '../src/common/editor/controller/recording/recording-transaction-types.ts';
import {
	createAudioEditorController, createCapturePool, createFfmpegStub, createMockStream,
	createMockTrack, createProjectStore, createRecordingControllerFactory, createRecordingEngine,
} from './helpers/audio-editor-recording-controller-harness.js';

test('Punch Again waits for the missing assignment and retries on both remembered tracks', async () => {
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: 'punch-removed-route' });
	const created: RecordingControllerFactoryOptions[] = [];
	type Options = NonNullable<Parameters<typeof createAudioEditorController>[1]>;
	const controller = createAudioEditorController(null, { store,
		engine: createRecordingEngine() as unknown as Options['engine'], ffmpeg: createFfmpegStub() as unknown as Options['ffmpeg'],
		recordingCapturePool: createCapturePool({ hardware: { default: () => createMockStream([createMockTrack('audio', { channelCount: 2 })]) } }) as unknown as Options['recordingCapturePool'],
		recordingControllerFactory: createRecordingControllerFactory(created) });
	try {
		await controller.ready;
		const voice = controller.getSnapshot().project?.tracks?.[0]?.id;
		assert.ok(voice);
		controller.actions.track.update(voice, { armed: true });
		const room = controller.actions.track.add({ armed: true });
		assert.ok(room);
		const unassigned = controller.actions.track.add({ armed: true });
		assert.ok(unassigned);
		const route = { kind: 'device', deviceId: 'default', channelCount: 1 } as const;
		await controller.actions.recording.setTrackInput(voice, { ...route, channelStart: 0 });
		await controller.actions.recording.setTrackInput(room, { ...route, channelStart: 1 });
		await controller.actions.recording.setTrackInput(unassigned, null);
		const chunk = { frameStart: 0, frames: 4096, channels: [new Float32Array(4096).fill(.25), new Float32Array(4096).fill(.5)] };
		controller.actions.timeline.setExactSelection(0, 4096, { trackIds: [voice, room, unassigned] });
		await controller.actions.recording.start({ multitrack: true });
		await created[0]!.onChunk(chunk);
		await controller.actions.recording.stop();
		assert.equal(controller.getSnapshot().project?.clips.length, 2);
		await controller.actions.recording.setTrackInput(room, null);
		await assert.rejects(controller.actions.recording.punchAgain(), /assign.+input/iu);
		assert.equal(created.length, 1);

		await controller.actions.recording.setTrackInput(room, { ...route, channelStart: 1 });
		assert.equal(await controller.actions.recording.punchAgain(), true);
		await created[1]!.onChunk(chunk);
		await controller.actions.recording.stop();
		const project = controller.getSnapshot().project;
		assert.ok(Array.isArray(project?.clips));
		assert.deepEqual(project.tracks?.map(track => [track.id, 'clipIds' in track && Array.isArray(track.clipIds) ? track.clipIds.length : 0]),
			[[voice, 1], [room, 1], [unassigned, 0]]);
		assert.equal(project.clips.length, 2);
	} finally { await controller.dispose(); }
});
