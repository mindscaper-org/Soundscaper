/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { AudioEditorCommand } from '../src/common/editor/commands/protocol.ts';
import { createEffect } from '../src/common/editor/effects.js';
import {
	createAudioTrack,
} from '../src/common/editor/project-media-factory.ts';
import { createAudioEditorProjectV17 } from '../src/common/editor/project-v17.ts';
import { importSoundscaperAudacityProject } from '../src/soundscaper/editor-audacity-project-import.ts';
import {
	createSoundscaperAutomationControllerBinding,
	resolveSoundscaperAutomationTarget,
} from '../src/soundscaper/editor-automation-controller.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { validateSoundscaperProject } from '../src/soundscaper/editor-project-validation.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

/**
 * The automation binding is inherited by every later production revision.
 *
 * That is why it takes the validator as an option: asking `validateSoundscaperProject`
 * about a V23 document refuses it outright, because V23 carries a field the closed
 * V21 record does not know. The resolve and preview ports were threaded with the
 * injected validator; the readback restore was not, and it runs in the gesture's
 * own `finally`. So on the revision the app actually mounts, every completed or
 * cancelled gesture ended in "Soundscaper V21 project contains an unsupported
 * field" — the lane was written and undoable, but the panel reported a failure
 * and the live parameter was left at the gesture's last previewed value.
 */

const NOW = '2026-08-19T12:00:00.000Z';
const ADDRESS = Object.freeze({
	kind: 'strip' as const,
	strip: Object.freeze({ kind: 'track' as const, id: 'voice' }),
	parameterId: 'gain' as const,
});

test('a V23 automation gesture completes and restores its readback', () => {
	const host = createHost();
	const binding = createSoundscaperAutomationControllerBinding(host.host, {
		validateProject: validateSoundscaperProject,
	});
	binding.actions.setMode('touch', 'voice-gain');
	host.startTransport();

	const token = binding.actions.beginGesture('voice-gain', 0.5);
	host.seek(20);
	binding.actions.previewGesture(token, 0.25);
	host.seek(30);
	assert.doesNotThrow(() => binding.actions.releaseGesture(token, 0.25));

	assert.equal(host.commitCount, 1);
	// The readback restore runs after the commit, so the last preview is the lane
	// value at the transport position rather than the gesture's own last value.
	assert.deepEqual(host.livePreviews.at(-1), [ADDRESS, 0.25]);
});

test('a cancelled V23 automation gesture restores its readback too', () => {
	const host = createHost();
	const binding = createSoundscaperAutomationControllerBinding(host.host, {
		validateProject: validateSoundscaperProject,
	});
	binding.actions.setMode('latch', 'voice-gain');
	host.startTransport();

	const token = binding.actions.beginGesture('voice-gain', 0.75);
	host.seek(15);
	binding.actions.previewGesture(token, 0.75);
	assert.doesNotThrow(() => binding.actions.cancelGesture(token));

	assert.equal(host.commitCount, 0);
	assert.deepEqual(host.livePreviews.at(-1), [ADDRESS, 0.5]);
});

test('Touch capture ends at its last playing sample even before the Stop notification arrives', () => {
	for (const stopPath of ['notification', 'release', 'preview'] as const) {
		const host = createHost();
		const binding = createSoundscaperAutomationControllerBinding(host.host);
		binding.actions.setMode('touch', 'voice-gain');
		host.startTransport();
		host.seek(10);
		const token = binding.actions.beginGesture('voice-gain', 0.5);
		host.seek(20);
		binding.actions.previewGesture(token, 0.25);
		host.seek(40);
		host.stopTransport(stopPath === 'notification');
		if (stopPath === 'release') binding.actions.releaseGesture(token, 0.75);
		if (stopPath === 'preview') assert.throws(() => binding.actions.previewGesture(token, 0.75), /active transport/iu);

		const points = host.host.project.automationLanes[0]?.points.map(({ position, value }) => [position, value]);
		assert.deepEqual(points, [[0, 0.5], [9, 0.5], [10, 0.5], [20, 0.25], [21, 0.5], [48_000, 0.5]], stopPath);
		assert.equal(host.commitCount, 1, stopPath);
		assert.equal(binding.actions.getSnapshot().active, false, stopPath);
		binding.dispose();
	}
});

test('switching to Read after an unreported rewind preserves the authored Touch envelope', () => {
	for (const [position, playing, expectedCommits] of [[15, true, 0], [30, true, 1], [0, false, 1]] as const) {
		const host = createHost();
		const binding = createSoundscaperAutomationControllerBinding(host.host);
		binding.actions.setMode('touch', 'voice-gain');
		host.startTransport();
		host.seek(10);
		const openingLane = host.host.project.automationLanes[0];
		const token = binding.actions.beginGesture('voice-gain', 0.75);
		host.seek(20, false);
		binding.actions.previewGesture(token, 0.25);
		host.seek(position, false);
		if (!playing) host.stopTransport(false);
		assert.equal(binding.actions.setMode('read').active, false);
		assert.equal(host.commitCount, expectedCommits, `mode switch at frame ${position}`);
		if (expectedCommits === 0) {
			assert.strictEqual(host.host.project.automationLanes[0], openingLane);
			assert.deepEqual(host.livePreviews.slice(2), [[ADDRESS, 0.5]]);
		}
		binding.dispose();
	}
});

test('a refused engine continuation restores the authored lane value through the scalar path', () => {
	for (const accepted of [false, true]) {
		const host = createHost();
		let restoreCalls = 0;
		const binding = createSoundscaperAutomationControllerBinding({ ...host.host,
			engine: { ...host.host.engine, restoreScheduledAutomationLane() { restoreCalls += 1; return accepted; } },
		});
		binding.actions.setMode('touch', 'voice-gain');
		host.startTransport();
		const token = binding.actions.beginGesture('voice-gain', 0.75);
		binding.actions.cancelGesture(token);
		assert.equal(restoreCalls, 1);
		assert.deepEqual(host.livePreviews.at(-1), [ADDRESS, accepted ? 0.75 : 0.5]);
		binding.dispose();
	}
});

test('retiring a gesture on project replacement does not schedule another project’s lane', () => {
	const host = createHost();
	const binding = createSoundscaperAutomationControllerBinding(host.host);
	binding.actions.setMode('touch', 'voice-gain');
	host.startTransport();
	binding.actions.beginGesture('voice-gain', 0.75);
	const previewsBeforeReplacement = host.livePreviews.length;

	host.replaceProject(createSoundscaperProject({ ...projectFixture(), id: 'another-project' }));
	assert.equal(binding.actions.getSnapshot().active, false);
	assert.equal(host.livePreviews.length, previewsBeforeReplacement);
	assert.equal(host.commitCount, 0);
	binding.dispose();
});

test('retiring a retargeted Touch gesture does not preview its new parameter', () => {
	const host = createHost();
	const binding = createSoundscaperAutomationControllerBinding(host.host);
	binding.actions.setMode('touch', 'voice-gain');
	host.startTransport();
	binding.actions.beginGesture('voice-gain', 0.75);
	const project = host.host.project;
	const lane = project.automationLanes[0]!;
	const retargeted = applySoundscaperProjectCommand(project, {
		type: 'automation-lane/set', laneId: lane.id, expected: { ...lane },
		lane: { ...lane, address: { ...ADDRESS, parameterId: 'pan' } },
	}, { now: NOW });
	host.replaceProject(retargeted);
	assert.equal(binding.actions.getSnapshot().active, false);
	assert.deepEqual(host.livePreviews, [[ADDRESS, 0.75]]);
	assert.equal(host.commitCount, 0);
	binding.dispose();
});

test('position ticks reuse a validated target until the document changes', () => {
	const host = createHost();
	let validations = 0;
	const binding = createSoundscaperAutomationControllerBinding(host.host, {
		validateProject: (project) => {
			validations += 1;
			return validateSoundscaperProject(project);
		},
	});
	binding.actions.setMode('write', 'voice-gain');
	host.startTransport();
	for (let frame = 1; frame <= 100; frame += 1) host.seek(frame);
	assert.equal(validations, 1);
	assert.equal(binding.actions.getSnapshot().active, true);

	host.setReadOnly(true);
	assert.equal(binding.actions.getSnapshot().mode, 'read');
	assert.equal(validations, 1);
	host.setReadOnly(false);
	binding.actions.setMode('write', 'voice-gain');
	assert.equal(validations, 1);

	host.replaceProject(projectFixture(true));
	assert.equal(validations, 2);
	assert.equal(binding.actions.getSnapshot().mode, 'read');
	binding.dispose();
});

test('a revision change on the same host object invalidates the automation lock cache', () => {
	const project = structuredClone(projectFixture());
	const host = createHost(project);
	const binding = createSoundscaperAutomationControllerBinding(host.host);
	binding.actions.setMode('touch', 'voice-gain');

	Object.assign(project.tracks[0]!, { locked: true });
	Object.assign(project, { revision: project.revision + 1 });
	host.replaceProject(project);

	assert.equal(binding.actions.getSnapshot().mode, 'read');
	assert.throws(() => binding.actions.setMode('touch', 'voice-gain'), /locked target/u);
	binding.dispose();
});

test('switching automation lanes reuses the validation of their shared document revision', () => {
	const project = projectFixture();
	const host = createHost(createSoundscaperProject({ ...project, automationLanes: [
		...project.automationLanes,
		{ id: 'voice-pan', address: { ...ADDRESS, parameterId: 'pan' }, timebase: 'absolute-samples',
			points: [{ id: 'pan-point', position: 0, value: 0 }], segments: [] },
	] }));
	let validations = 0;
	const binding = createSoundscaperAutomationControllerBinding(host.host, {
		validateProject(document) {
			validations += 1;
			return validateSoundscaperProject(document);
		},
	});
	for (let index = 0; index < 10; index += 1) {
		assert.equal(binding.actions.setMode('touch', 'voice-gain').laneId, 'voice-gain');
		assert.equal(binding.actions.setMode('touch', 'voice-pan').laneId, 'voice-pan');
	}
	assert.equal(validations, 1);
	binding.dispose();
});

test('a bus compressor gesture reads its own parameter and restores the authored beat value', () => {
	const address = {
		kind: 'effect', strip: { kind: 'mixer-node', id: 'dialogue' },
		effectId: 'dialogue-compressor', parameterId: 'threshold',
	} as const;
	const compressor = createEffect('compressor', { id: 'dialogue-compressor', params: { threshold: -10 } });
	const decoded = createAudioEditorProjectV17({
		id: 'dialogue-mixer', now: NOW, tracks: [createAudioTrack({ id: 'voice' })],
		mixer: {
			groups: [{ id: 'dialogue', name: 'Dialogue', effects: [compressor] }],
			sends: [], routes: { voice: { groupId: 'dialogue', sends: {} } },
		},
	});
	const project = importSoundscaperAudacityProject(decoded, {
		sendTaps: [], automationLanes: [{
			id: 'compressor-threshold', address, timebase: 'musical-beats',
			points: [
				{ id: 'start', position: { num: 0, den: 1 }, value: -24 },
				{ id: 'end', position: { num: 1, den: 1 }, value: -12 },
			],
			segments: [{ kind: 'linear' }],
		}],
	});
	assert.equal(resolveSoundscaperAutomationTarget(project, 'compressor-threshold')?.controlValue, -10);
	const host = createHost(project);
	const binding = createSoundscaperAutomationControllerBinding(host.host);
	try {
		binding.actions.setMode('latch', 'compressor-threshold');
		host.startTransport();
		const token = binding.actions.beginGesture('compressor-threshold', -8);
		host.seek(12_000);
		binding.actions.previewGesture(token, -8);
		assert.deepEqual(host.livePreviews.at(-1), [address, -8]);
		assert.equal(binding.actions.cancelGesture(token), true);
		assert.deepEqual(host.livePreviews.at(-1), [address, -18]);
		assert.equal(host.commitCount, 0);
	} finally {
		binding.dispose();
	}
});

test('setup failure releases every acquired automation subscription and records cleanup failure', () => {
	const { host } = createHost();
	const failure = new Error('State subscription failed');
	const cleanupFailure = new Error('Document release failed');
	const releases: string[] = [];
	assert.throws(() => createSoundscaperAutomationControllerBinding({
		...host,
		subscribe: () => () => { releases.push('document'); throw cleanupFailure; },
		engine: {
			...host.engine,
			subscribePosition: () => () => { releases.push('position'); },
			subscribeState: () => { throw failure; },
		},
	}), (error: unknown) => {
		assert.ok(error instanceof AggregateError);
		assert.equal(error.cause, failure);
		assert.deepEqual(error.errors, [failure, cleanupFailure]);
		return true;
	});
	assert.deepEqual(releases, ['document', 'position']);
});

test('disposal retries failed automation subscription releases exactly once', () => {
	const { host } = createHost();
	const failures = [new Error('Document release failed'), new Error('State release failed')];
	const releases: string[] = [];
	let firstAttempt = true;
	const binding = createSoundscaperAutomationControllerBinding({
		...host,
		subscribe: () => () => {
			releases.push('document');
			if (firstAttempt) throw failures[0];
		},
		engine: {
			...host.engine,
			subscribePosition: () => () => { releases.push('position'); },
			subscribeState: () => () => {
				releases.push('state');
				if (firstAttempt) throw failures[1];
			},
		},
	});
	assert.throws(() => binding.dispose(), (error: unknown) => {
		assert.ok(error instanceof AggregateError);
		assert.equal(error.cause, failures[0]);
		assert.deepEqual(error.errors, failures);
		return true;
	});
	firstAttempt = false;
	binding.dispose();
	binding.dispose();
	assert.deepEqual(releases, ['document', 'position', 'state', 'document', 'state']);
});

function createHost(initialProject = projectFixture()) {
	let project = initialProject;
	let readOnly = false;
	let positionFrame = 0;
	let transportState = 'stopped';
	let commitCount = 0;
	const livePreviews: Array<readonly [unknown, number]> = [];
	const documentListeners = new Set<() => void>();
	const positionListeners = new Set<() => void>();
	const stateListeners = new Set<() => void>();
	const host = {
		get project() { return project; },
		engine: {
			getPositionFrames: () => positionFrame,
			getState: () => ({ state: transportState }),
			previewScheduledParameter: (address: unknown, value: number) => {
				livePreviews.push([address, value]);
				return true;
			},
			subscribePosition: (listener: () => void) => {
				positionListeners.add(listener);
				return () => positionListeners.delete(listener);
			},
			subscribeState: (listener: () => void) => {
				stateListeners.add(listener);
				return () => stateListeners.delete(listener);
			},
		},
		actions: { edit: { commit: (command: unknown) => {
			commitCount += 1;
			project = applySoundscaperProjectCommand(project, command as AudioEditorCommand, { now: NOW });
			for (const listener of documentListeners) listener();
			return project;
		} } },
		getSnapshot: () => ({ readOnly, lockReadOnly: false, transportState }),
		subscribe: (listener: () => void) => {
			documentListeners.add(listener);
			return () => documentListeners.delete(listener);
		},
	};
	return {
		host,
		livePreviews,
		get commitCount() { return commitCount; },
		setReadOnly(value: boolean) {
			readOnly = value;
			for (const listener of documentListeners) listener();
		},
		replaceProject(value: ReturnType<typeof projectFixture>) {
			project = value;
			for (const listener of documentListeners) listener();
		},
		startTransport() {
			transportState = 'playing';
			for (const listener of stateListeners) listener();
		},
		stopTransport(notify = true) {
			transportState = 'stopped';
			if (notify) for (const listener of stateListeners) listener();
		},
		seek(frame: number, notify = true) {
			positionFrame = frame;
			if (notify) for (const listener of positionListeners) listener();
		},
	};
}

function projectFixture(locked = false) {
	return createSoundscaperProject({
		id: 'automation-v23-project',
		title: 'Automation V23 project',
		now: NOW,
		tracks: [createAudioTrack({ id: 'voice', name: 'Voice', clipIds: [], locked })],
		sequences: [{ id: 'main-sequence', trackIds: ['voice'] }],
		primarySequenceId: 'main-sequence',
		automationLanes: [{
			id: 'voice-gain',
			address: ADDRESS,
			timebase: 'absolute-samples',
			points: [
				{ id: 'start', position: 0, value: 0.5 },
				{ id: 'end', position: 48_000, value: 0.5 },
			],
			segments: [{ kind: 'linear' }],
		}],
	});
}
