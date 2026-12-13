/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { AudioEditorCommand } from '../src/common/editor/commands/protocol.ts';
import { stripParameterDescriptor } from '../src/common/editor/effect-parameter-descriptors.ts';
import {
	createSoundscaperAutomationControllerBinding,
	resolveSoundscaperAutomationTarget,
} from '../src/soundscaper/editor-automation-controller.ts';
import { createSoundscaperAutomationSession } from '../src/soundscaper/editor-automation-session.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import {
	createSoundscaperProjectHistory,
	executeSoundscaperProjectCommand,
	redoSoundscaperProjectCommand,
	undoSoundscaperProjectCommand,
} from '../src/soundscaper/editor-project-history.ts';
import {
	createSoundscaperProject,
	type SoundscaperProject,
} from '../src/soundscaper/editor-project.ts';

import {
	armWritingGesture,
	AUTOMATION_FIXTURE_NOW as NOW,
	createFixture,
	projectFixture,
	type MutableAuthority,
} from './helpers/soundscaper-automation-session-fixtures.ts';

test('the session coordinator applies every ownership mode across gestures and transport', () => {
	const fixture = createFixture();
	for (const expected of [
		{ mode: 'read' as const, gesture: 'lane', after: 'lane', commits: 0 },
		{ mode: 'trim' as const, gesture: 'trimmed-lane', after: 'lane', commits: 1 },
		{ mode: 'touch' as const, gesture: 'control', after: 'lane', commits: 1 },
		{ mode: 'latch' as const, gesture: 'control', after: 'control', commits: 1 },
	] as const) {
		fixture.reset();
		fixture.authority.transportState = 'playing';
		fixture.authority.positionFrame = 10;
		fixture.coordinator.setMode(expected.mode, 'voice-gain');
		const token = fixture.coordinator.beginGesture('voice-gain', 0.5);
		assert.equal(token.type, 'soundscaper-automation-gesture-v21');
		fixture.authority.positionFrame = 20;
		const preview = fixture.coordinator.previewGesture(token, 0.8);
		assert.equal(preview.owner, expected.gesture, expected.mode);
		fixture.authority.positionFrame = 30;
		const released = fixture.coordinator.releaseGesture(token, 0.7);
		assert.equal(released.owner, expected.after, expected.mode);
		if (expected.mode === 'latch') {
			assert.equal(fixture.commits.length, 0);
			fixture.authority.positionFrame = 40;
			fixture.coordinator.synchronize();
			fixture.authority.transportState = 'stopped';
			fixture.coordinator.synchronize();
		}
		assert.equal(fixture.commits.length, expected.commits, expected.mode);
		assert.equal(fixture.coordinator.getSnapshot().capturePointCount, 0);
	}

	fixture.reset();
	fixture.coordinator.setMode('write', 'voice-gain');
	assert.equal(fixture.coordinator.getSnapshot().active, false);
	fixture.authority.positionFrame = 10;
	fixture.authority.transportState = 'playing';
	fixture.coordinator.synchronize();
	assert.equal(fixture.coordinator.getSnapshot().active, true);
	const token = fixture.coordinator.beginGesture('voice-gain', 0.5);
	fixture.authority.positionFrame = 20;
	assert.equal(fixture.coordinator.previewGesture(token, 0.25).owner, 'control');
	fixture.coordinator.releaseGesture(token, 0.25);
	assert.equal(fixture.commits.length, 0);
	fixture.authority.positionFrame = 30;
	fixture.coordinator.synchronize();
	fixture.authority.transportState = 'stopped';
	fixture.coordinator.synchronize();
	assert.equal(fixture.commits.length, 1);
	assert.equal(fixture.commits[0]?.type, 'automation-lane/set');
	assert.equal(fixture.coordinator.getSnapshot().mode, 'write');
});

test('trim preview refuses a descriptor-range overflow before capture or preview publication', () => {
	const fixture = createFixture();
	fixture.authority.transportState = 'playing';
	fixture.authority.positionFrame = 10;
	fixture.coordinator.setMode('trim', 'voice-gain');
	const token = fixture.coordinator.beginGesture('voice-gain', 0);
	fixture.authority.positionFrame = 20;
	assert.throws(
		() => fixture.coordinator.previewGesture(token, 4),
		/parameter range/iu,
	);
	assert.equal(fixture.commits.length, 0);
	assert.equal(fixture.coordinator.getSnapshot().capturePointCount, 1);
	assert.equal(fixture.coordinator.cancelGesture(token), true);
});

void test('starting Write resolves the armed target once for its first capture point', () => {
	const project = projectFixture();
	const authority: MutableAuthority = {
		projectId: project.id, projectRevision: project.revision, readOnly: false, lockReadOnly: false,
		transportState: 'stopped', positionFrame: 0, sampleRate: project.sampleRate, tempoMap: project.tempoMap,
	};
	const resolutions: string[] = [];
	const session = createSoundscaperAutomationSession({
		captureAuthority: () => authority,
		resolveTarget(id) { resolutions.push(id); return resolveSoundscaperAutomationTarget(project, id); },
		commit: () => assert.fail('starting Write must not commit an edit'),
	});
	assert.equal(session.setMode('write', 'voice-gain').active, false);
	resolutions.length = 0;
	authority.transportState = 'playing';
	authority.positionFrame = 32;
	assert.equal(session.synchronize(), null);
	const capture = session.getSnapshot();
	assert.deepEqual([capture.mode, capture.active, capture.laneId, capture.capturePointCount], ['write', true, 'voice-gain', 1]);
	assert.deepEqual(resolutions, ['voice-gain']);
});

test('a rejected gesture start leaves the armed lane ready for a valid gesture', () => {
	const fixture = createFixture();
	fixture.authority.transportState = 'playing';
	fixture.coordinator.setMode('touch', 'voice-gain');
	const armed = fixture.coordinator.getSnapshot();
	assert.throws(() => fixture.coordinator.beginGesture('voice-gain', 5), /parameter range/iu);
	assert.deepEqual(fixture.coordinator.getSnapshot(), armed);
	const token = fixture.coordinator.beginGesture('voice-gain', 0.5);
	assert.equal(fixture.coordinator.cancelGesture(token), true);
});

test('re-grabbing a latched control retires the previous gesture token', () => {
	const fixture = createFixture();
	const first = armWritingGesture(fixture, 'latch');
	fixture.authority.positionFrame = 20;
	fixture.coordinator.releaseGesture(first, 0.25);
	fixture.authority.positionFrame = 30;
	const second = fixture.coordinator.beginGesture('voice-gain', 0.75);
	assert.notEqual(first.generation, second.generation);
	assert.throws(() => fixture.coordinator.previewGesture(first, 0.25), /stale/iu);
	assert.throws(() => fixture.coordinator.releaseGesture(first), /stale/iu);
	assert.throws(() => fixture.coordinator.cancelGesture(first), /stale/iu);
	assert.equal(fixture.coordinator.previewGesture(second, 0.75).value, 0.75);
});

test('switching modes discards an unsynchronized capture from a stale project revision', () => {
	const fixture = createFixture();
	const token = armWritingGesture(fixture, 'latch');
	fixture.authority.positionFrame = 20;
	fixture.coordinator.releaseGesture(token, 0.25);
	fixture.authority.projectRevision = fixture.authority.projectRevision! + 1;
	assert.equal(fixture.coordinator.setMode('read').active, false);
	assert.equal(fixture.commits.length, 0);
	assert.equal(fixture.restores, 1);
});

void test('an ordinary project edit retires stale automation capture before resolving its former target', () => {
	let project = projectFixture();
	const positionFrame = 20;
	let targetResolutions = 0;
	let restores = 0;
	const coordinator = createSoundscaperAutomationSession({
		captureAuthority: () => ({ projectId: project.id, projectRevision: project.revision, readOnly: false, lockReadOnly: false,
			transportState: 'playing', positionFrame, sampleRate: project.sampleRate, tempoMap: project.tempoMap }),
		resolveTarget: id => { ++targetResolutions; return resolveSoundscaperAutomationTarget(project, id); },
		commit: () => assert.fail('an old capture cannot write to the edited project'),
		restoreReadback: () => { ++restores; },
	});
	coordinator.setMode('touch', 'voice-gain');
	const stale = coordinator.beginGesture('voice-gain', 0.5);
	coordinator.previewGesture(stale, 0.75);
	project = applySoundscaperProjectCommand(project, { type: 'project/rename', title: 'Edited during playback' }, { now: NOW });
	targetResolutions = 0;
	assert.equal(coordinator.synchronize(), null);
	assert.equal(targetResolutions, 0);
	assert.equal(restores, 1);
	assert.equal(coordinator.getSnapshot().active, false);
	assert.throws(() => coordinator.releaseGesture(stale), /active automation gesture is required/u);
	coordinator.setMode('touch', 'voice-gain');
	const current = coordinator.beginGesture('voice-gain', 0.25);
	assert.ok(targetResolutions > 0);
	assert.equal(coordinator.cancelGesture(current), true);
});

for (const mode of ['touch', 'write'] as const) {
	test(`switching to ${mode} respects a project lock acquired by the outgoing commit`, () => {
		const fixture = createFixture({ afterCommit: authority => { authority.lockReadOnly = true; } });
		const gesture = armWritingGesture(fixture, 'latch');
		fixture.authority.positionFrame = 20;
		fixture.coordinator.previewGesture(gesture, 0.75);
		assert.throws(() => fixture.coordinator.setMode(mode, 'voice-gain'), /requires writable project authority/u);
		assert.equal(fixture.commits.length, 1);
		assert.equal(fixture.coordinator.getSnapshot().mode, 'read');
	});
}

for (const mode of ['latch', 'write'] as const) {
	test(`${mode} publishes one preview for repeated transport notifications at the same frame and phase`, () => {
		const previews: number[] = [];
		const fixture = createFixture({ preview: ({ frame }) => { previews.push(frame); } });
		const gesture = armWritingGesture(fixture, mode);
		fixture.authority.positionFrame = 20;
		fixture.coordinator.previewGesture(gesture, 0.65);
		fixture.coordinator.releaseGesture(gesture);
		previews.length = 0;

		for (let notification = 0; notification < 32; notification += 1) fixture.coordinator.synchronize();
		assert.deepEqual(previews, [20], 'the new phase previews once');
		fixture.authority.positionFrame = 21;
		fixture.coordinator.synchronize();
		assert.deepEqual(previews, [20, 21]);
		assert.equal(fixture.coordinator.getSnapshot().capturePointCount, 3);

		fixture.authority.transportState = 'stopped';
		fixture.coordinator.synchronize();
		assert.equal(fixture.commits.length, 1);
	});
}

test('release after an unobserved transport failure discards automation capture', () => {
	const fixture = createFixture();
	const token = armWritingGesture(fixture, 'touch');
	fixture.authority.positionFrame = 20;
	fixture.coordinator.previewGesture(token, 0.25);
	fixture.authority.transportState = 'failed';
	assert.throws(() => fixture.coordinator.releaseGesture(token), /authority/iu);
	assert.equal(fixture.commits.length, 0);
	assert.equal(fixture.restores, 1);
});

test('musical capture prepares tempo facts once and retains exact capture positions', () => {
	const base = projectFixture();
	const tempoMap = { mode: 'musical' as const, events: Array.from({ length: 64 }, (_, num) => ({
		beat: { num, den: 1 }, bpm: { num: 120, den: 1 },
	})) };
	const project = createSoundscaperProject({ ...base, tempoMap, automationLanes: [{
		...base.automationLanes[0]!, timebase: 'musical-beats', points: [
			{ id: 'start', position: { num: 0, den: 1 }, value: 0.5 },
			{ id: 'end', position: { num: 100, den: 1 }, value: 0.5 },
		],
	}] });
	const fixture = createFixture({ project });
	let tempoReads = 0;
	fixture.authority.tempoMap = { ...tempoMap, events: new Proxy(tempoMap.events, {
		get(target, property, receiver) {
			if (typeof property === 'string' && /^\d+$/u.test(property)) tempoReads += 1;
			return Reflect.get(target, property, receiver);
		},
	}) };
	fixture.authority.transportState = 'playing';
	fixture.coordinator.setMode('touch', 'voice-gain');
	const token = fixture.coordinator.beginGesture();
	const preparationReads = tempoReads;
	for (let frame = 24_000; frame <= 240_000; frame += 24_000) {
		assert.equal(fixture.coordinator.previewGesture(token, 0.25, frame).value, 0.25);
	}
	assert.equal(tempoReads, preparationReads, 'subsequent gesture samples do not re-read the tempo map');
	const released = fixture.coordinator.releaseGesture(token, 0.25, 264_000);
	assert.ok(released.result?.lane);
	assert.ok((released.result.lane.points as { position: unknown }[]).some(({ position }) =>
		JSON.stringify(position) === JSON.stringify({ num: 11, den: 1 })));
});

test('a backward seek or loop refuses capture and restores readback without committing', () => {
	for (const mode of ['trim', 'touch', 'latch', 'write'] as const) {
		for (const observed of [false, true]) {
			const fixture = createFixture();
			const token = armWritingGesture(fixture, mode);
			fixture.authority.positionFrame = 20;
			fixture.coordinator.synchronize();
			fixture.coordinator.previewGesture(token, 0.75);
			fixture.authority.positionFrame = 15;
			if (observed) {
				fixture.coordinator.synchronize();
				fixture.authority.positionFrame = 30;
				fixture.coordinator.synchronize();
			} else assert.throws(() => fixture.coordinator.previewGesture(token, 0.25), /non-monotonic|seek|loop|backward/iu);
			assert.equal(fixture.coordinator.getSnapshot().active, false, mode);
			assert.equal(fixture.restores, 1, mode);
			assert.throws(() => fixture.coordinator.releaseGesture(token), /active|stale/iu, mode);
			assert.equal(fixture.commits.length, 0, mode);
		}
	}
});

test('every writing gesture mode creates exactly one real history transaction and survives undo and redo', () => {
	for (const mode of ['trim', 'touch', 'latch', 'write'] as const) {
		const fixture = createHistoryFixture();
		const originalLane = fixture.history.present.automationLanes[0]!;
		const token = armWritingGesture(fixture, mode);
		fixture.authority.positionFrame = 20;
		fixture.coordinator.previewGesture(token, mode === 'trim' ? 0.75 : 0.25);
		fixture.authority.positionFrame = 30;
		const released = fixture.coordinator.releaseGesture(token, mode === 'trim' ? 0.75 : 0.25);
		if (mode === 'latch' || mode === 'write') {
			assert.equal(released.committed, false, mode);
			fixture.authority.positionFrame = 40;
			fixture.coordinator.synchronize();
			fixture.authority.transportState = 'stopped';
			fixture.coordinator.synchronize();
		} else {
			assert.equal(released.committed, true, mode);
		}

		const committedLane = fixture.history.present.automationLanes[0]!;
		assert.notDeepEqual(committedLane, originalLane, mode);
		assert.equal(fixture.commitCount, 1, mode);
		assert.equal(fixture.history.undoStack.length, 1, mode);
		assert.equal(fixture.history.redoStack.length, 0, mode);
		assert.deepEqual(fixture.history.undoStack[0]?.command, {
			type: 'automation-lane/set',
			laneId: 'voice-gain',
			expected: originalLane,
			lane: committedLane,
		}, mode);

		fixture.undo();
		assert.deepEqual(fixture.history.present.automationLanes[0], originalLane, `${mode}: undo`);
		assert.equal(fixture.history.redoStack.length, 1, mode);
		fixture.redo();
		assert.deepEqual(fixture.history.present.automationLanes[0], committedLane, `${mode}: redo`);
		assert.equal(fixture.commitCount, 1, mode);
		assert.throws(
			() => fixture.coordinator.releaseGesture(token, 0.25),
			/active|stale|generation/iu,
			mode,
		);
	}
});

test('the product controller binding resolves exact targets and follows host lifecycle signals', () => {
	let project = projectFixture();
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
	const target = resolveSoundscaperAutomationTarget(project, 'voice-gain');
	assert.equal(target?.controlValue, 1);
	assert.deepEqual(target?.descriptor.address, target?.lane.address);
	const binding = createSoundscaperAutomationControllerBinding(host);
	binding.actions.setMode('touch', 'voice-gain');
	transportState = 'playing';
	for (const listener of stateListeners) listener();
	positionFrame = 10;
	const token = binding.actions.beginGesture('voice-gain', 0.5);
	positionFrame = 20;
	for (const listener of positionListeners) listener();
	binding.actions.previewGesture(token, 0.25);
	positionFrame = 30;
	binding.actions.releaseGesture(token, 0.25);
	assert.equal(commitCount, 1);
	assert.equal(project.automationLanes[0]?.points.find(({ position }) => position === 30)?.value, 0.25);
	assert.equal(project.automationLanes[0]?.points.at(-1)?.id, 'end');
	assert.ok(livePreviews.length >= 4);
	assert.deepEqual(livePreviews.at(-1), [project.automationLanes[0]?.address, 0.25]);
	assert.equal(binding.actions.getSnapshot().mode, 'touch');
	readOnly = true;
	for (const listener of documentListeners) listener();
	assert.equal(binding.actions.getSnapshot().mode, 'read');
	binding.dispose();
	assert.equal(documentListeners.size, 0);
	assert.equal(positionListeners.size, 0);
	assert.equal(stateListeners.size, 0);
});

test('session disposal remains retired when readback restoration fails', () => {
	const failure = new Error('automation readback restoration failed');
	const fixture = createFixture({ restoreFailure: failure });
	armWritingGesture(fixture, 'touch');

	assert.throws(() => fixture.coordinator.dispose(), (error: unknown) => error === failure);
	assert.deepEqual(
		fixture.coordinator.getSnapshot(),
		{
			mode: 'read',
			laneId: null,
			active: false,
			gestureActive: false,
			generation: 1,
			owner: 'lane',
			capturePointCount: 0,
		},
	);
	assert.throws(() => fixture.coordinator.setMode('read'), /disposed/iu);
});

test('a failed automation commit restores readback exactly once and preserves the failure', () => {
	const failure = new Error('automation commit rejected');
	const fixture = createFixture({ commitFailure: failure });
	const token = armWritingGesture(fixture, 'touch');
	fixture.authority.positionFrame = 20;
	fixture.coordinator.previewGesture(token, 0.25);
	fixture.authority.positionFrame = 30;

	assert.throws(
		() => fixture.coordinator.releaseGesture(token, 0.25),
		(error: unknown) => error === failure,
	);
	assert.equal(fixture.commits.length, 1);
	assert.equal(fixture.restores, 1);
});

test('a failed automation commit retains a simultaneous readback failure', () => {
	const commitFailure = new Error('automation commit lost authority');
	const restoreFailure = new Error('automation readback could not restore the audition');
	const fixture = createFixture({ commitFailure, restoreFailure });
	const token = armWritingGesture(fixture, 'touch');
	fixture.authority.positionFrame = 20;
	fixture.coordinator.previewGesture(token, 0.25);
	fixture.authority.positionFrame = 30;

	assert.throws(() => fixture.coordinator.releaseGesture(token, 0.25), (error: unknown) => {
		assert.ok(error instanceof AggregateError);
		assert.strictEqual(error.cause, commitFailure);
		assert.deepEqual(error.errors, [commitFailure, restoreFailure]);
		return true;
	});
	assert.equal(fixture.commits.length, 1);
	assert.equal(fixture.restores, 1);
	assert.equal(fixture.coordinator.getSnapshot().active, false);
	fixture.coordinator.dispose();
	assert.equal(fixture.restores, 1);
});

test('every writing mode cancels on each authority loss without entering history', () => {
	const causes = [
		'cancel', 'read-only', 'lock', 'target-removal', 'project-change',
		'revision-change', 'transport-failure',
	] as const;
	for (const mode of ['trim', 'touch', 'latch', 'write'] as const) {
		for (const cause of causes) {
			const fixture = createFixture();
			const token = armWritingGesture(fixture, mode);
			fixture.authority.positionFrame = 20;
			fixture.coordinator.previewGesture(token, 0.25);
			if (cause === 'cancel') fixture.coordinator.cancelGesture(token);
			else {
				if (cause === 'read-only') fixture.authority.readOnly = true;
				if (cause === 'lock') fixture.targetLocked = true;
				if (cause === 'target-removal') fixture.targetAvailable = false;
				if (cause === 'project-change') fixture.authority.projectId = 'replacement';
				if (cause === 'revision-change') fixture.authority.projectRevision = 1;
				if (cause === 'transport-failure') fixture.authority.transportState = 'failed';
				fixture.coordinator.synchronize();
			}
			const label = `${mode}: ${cause}`;
			assert.equal(fixture.commits.length, 0, label);
			assert.equal(fixture.coordinator.getSnapshot().active, false, label);
			assert.equal(fixture.restores, 1, label);
			if (cause !== 'cancel') assert.equal(fixture.coordinator.getSnapshot().mode, 'read', label);
		}
	}
});

function createHistoryFixture() {
	const project = projectFixture();
	let history = createSoundscaperProjectHistory(project);
	let commitCount = 0;
	const authority: MutableAuthority = {
		projectId: project.id,
		projectRevision: project.revision,
		readOnly: false,
		lockReadOnly: false,
		transportState: 'stopped',
		positionFrame: 0,
		sampleRate: project.sampleRate,
		tempoMap: project.tempoMap,
	};
	const coordinator = createSoundscaperAutomationSession<SoundscaperProject>({
		captureAuthority: () => authority,
		resolveTarget: (laneId) => {
			const lane = history.present.automationLanes.find(({ id }) => id === laneId);
			return lane ? {
				lane,
				descriptor: stripParameterDescriptor(lane.address),
				controlValue: 0.5,
				locked: false,
			} : null;
		},
		commit: (command) => {
			commitCount += 1;
			history = executeSoundscaperProjectCommand(
				history,
				command as AudioEditorCommand,
				{ now: NOW },
			);
			authority.projectRevision = history.present.revision;
			return history.present;
		},
	});
	const synchronizeRevision = () => { authority.projectRevision = history.present.revision; };
	return {
		authority,
		coordinator,
		get history() { return history; },
		get commitCount() { return commitCount; },
		undo() {
			history = undoSoundscaperProjectCommand(history, { now: NOW });
			synchronizeRevision();
		},
		redo() {
			history = redoSoundscaperProjectCommand(history, { now: NOW });
			synchronizeRevision();
		},
	};
}
