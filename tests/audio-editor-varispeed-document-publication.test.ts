/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createSoundscaperProjectRuntimeSelection } from '../src/soundscaper/editor-project-runtime-selection.ts';
import { COPY, createAudioEditorController, createProjectStore } from './helpers/audio-editor-controller-harness.js';
import { createTransportFixture } from './helpers/audio-editor-transport-fixture.ts';
import { MockAudioContext } from './helpers/mock-audio-context.js';

test('play and pause at the chosen speed publish only actual document changes', async context => {
	const originalAudioContext = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');
	Object.defineProperty(globalThis, 'AudioContext', { value: MockAudioContext, configurable: true });
	context.after(() => {
		if (originalAudioContext) Object.defineProperty(globalThis, 'AudioContext', originalAudioContext);
		else Reflect.deleteProperty(globalThis, 'AudioContext');
	});
	const runtime = createSoundscaperProjectRuntimeSelection();
	const controller = createAudioEditorController(null, {
		headless: true, locale: 'en', copy: COPY, projectRuntime: runtime,
		sessionController: runtime.createSessionController(),
		store: createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: context.name }),
	});
	context.after(async () => { await controller.dispose(); });
	await controller.ready;
	await controller.actions.generators.generate('tone', { frequency: 440, durationSeconds: 1, channelCount: 1 });

	const documents: ReturnType<typeof controller.getSnapshot>[] = [];
	const transportStates: string[] = [];
	context.after(controller.subscribe(() => { documents.push(controller.getSnapshot()); }));
	context.after(controller.subscribeTelemetry(() => { transportStates.push(controller.getTelemetrySnapshot().transportState); }));
	const { transport } = controller.actions;
	assert.equal(transport.setPlayAtSpeedRate(1.5), 1.5);
	assert.deepEqual(documents.splice(0).map(snapshot => snapshot.playbackOptions), [{ rate: 1.5, mode: 'naive', preparing: false }]);

	assert.equal(await transport.playPause(), true);
	assert.equal(controller.engine.getState().state, 'playing');
	assert.equal(controller.engine.getState().playbackMode, 'naive');
	assert.equal(controller.engine.getState().playbackRate, 1.5);
	assert.deepEqual(documents.splice(0).map(snapshot => snapshot.playbackOptions.preparing), [true, true, false]);

	const beforePause = controller.getSnapshot();
	await transport.playPause();
	assert.equal(controller.engine.getState().state, 'paused');
	assert.equal(transportStates.at(-1), 'paused');
	assert.equal(documents.length, 0);
	assert.equal(controller.getSnapshot(), beforePause);
});

test('setting the same normalized speed leaves the document publication unchanged', () => {
	const { service, state, calls } = createTransportFixture();
	assert.equal(service.setPlayAtSpeedRate(3), 3);
	assert.equal(calls.publishes, 1);

	state.preferences.playback.playAtSpeedMode = 'staffpad';
	assert.equal(service.setPlayAtSpeedRate(3), 2);
	assert.equal(state.playAtSpeedRate, 2);
	assert.equal(calls.publishes, 2);

	assert.equal(service.setPlayAtSpeedRate(2.5), 2);
	assert.equal(service.setPlayAtSpeedRate(2), 2);
	assert.equal(calls.publishes, 2);
});
