/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { evaluateAutomationLaneAtFrameV21 } from '../src/common/editor/automation-lane-v21.ts';
import type { AudioEditorCommand } from '../src/common/editor/commands/protocol.ts';
import { stripParameterDescriptor } from '../src/common/editor/effect-parameter-descriptors.ts';
import {
	createAudioTrack,
} from '../src/common/editor/project-media-factory.ts';
import {
	createSoundscaperAutomationSession,
	type SoundscaperAutomationAuthority,
	type SoundscaperAutomationGestureToken,
	type SoundscaperAutomationSession,
} from '../src/soundscaper/editor-automation-session.ts';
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

const NOW = '2026-08-14T12:00:00.000Z';
const ADDRESS = Object.freeze({
	kind: 'strip' as const,
	strip: Object.freeze({ kind: 'track' as const, id: 'voice' }),
	parameterId: 'gain' as const,
});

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

test('a backward seek or loop refuses capture and restores readback without committing', () => {
	const fixture = createFixture();
	fixture.authority.transportState = 'playing';
	fixture.authority.positionFrame = 100;
	fixture.coordinator.setMode('touch', 'voice-gain');
	const token = fixture.coordinator.beginGesture('voice-gain', 0.5);
	fixture.authority.positionFrame = 200;
	fixture.coordinator.previewGesture(token, 0.75);
	fixture.authority.positionFrame = 150;
	assert.throws(
		() => fixture.coordinator.previewGesture(token, 0.25),
		/non-monotonic|seek|loop|backward/iu,
	);
	assert.equal(fixture.commits.length, 0);
	assert.equal(fixture.restores, 1);
	assert.equal(fixture.coordinator.getSnapshot().active, false);
	assert.throws(() => fixture.coordinator.releaseGesture(token), /active|stale|generation/iu);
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

test('completing Touch reads the committed lane at the exact release frame', () => {
	const f = createHistoryFixture();
	const target = stripParameterDescriptor(ADDRESS);
	assert.equal(target.defaultValue, 1);
	assert.deepEqual(target.address, f.history.present.automationLanes[0]?.address);
	const token = armWritingGesture(f, 'touch');
	f.authority.positionFrame = 20;
	f.coordinator.previewGesture(token, 0.25);
	f.authority.positionFrame = 30;
	assert.doesNotThrow(() => f.coordinator.releaseGesture(token, 0.25));

	const lane = f.history.present.automationLanes[0];
	assert.equal(f.commitCount, 1);
	assert.equal(lane?.points.find(({ position }) => position === 30)?.value, 0.25);
	assert.equal(lane?.points.at(-1)?.id, 'end');
	assert.deepEqual(f.readback, [[ADDRESS, 0.25]]);
	assert.equal(f.coordinator.getSnapshot().mode, 'touch');
	f.authority.readOnly = true;
	f.coordinator.synchronize();
	assert.equal(f.coordinator.getSnapshot().mode, 'read');
	f.coordinator.dispose();
});

test('cancelling Latch reads the original lane without an edit', () => {
	const f = createHistoryFixture();
	const original = f.history.present.automationLanes[0];
	const token = armWritingGesture(f, 'latch');
	f.authority.positionFrame = 15;
	f.coordinator.previewGesture(token, 0.75);
	assert.doesNotThrow(() => f.coordinator.cancelGesture(token));

	assert.equal(f.commitCount, 0);
	assert.equal(f.history.present.automationLanes[0], original);
	assert.deepEqual(f.readback, [[ADDRESS, 0.5]]);
	f.coordinator.dispose();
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

interface MutableAuthority extends SoundscaperAutomationAuthority {
	projectId: string | null;
	projectRevision: number | null;
	readOnly: boolean;
	lockReadOnly: boolean;
	transportState: string;
	positionFrame: number;
	sampleRate: number;
	tempoMap?: SoundscaperAutomationAuthority['tempoMap'];
}

function armWritingGesture<Result>(
	fixture: Readonly<{
		authority: MutableAuthority;
		coordinator: SoundscaperAutomationSession<Result>;
	}>,
	mode: 'trim' | 'touch' | 'latch' | 'write',
): SoundscaperAutomationGestureToken {
	fixture.coordinator.setMode(mode, 'voice-gain');
	fixture.authority.positionFrame = 10;
	fixture.authority.transportState = 'playing';
	if (mode === 'write') fixture.coordinator.synchronize();
	return fixture.coordinator.beginGesture('voice-gain', 0.5);
}

function createHistoryFixture() {
	const project = projectFixture();
	let history = createSoundscaperProjectHistory(project);
	let commitCount = 0;
	const readback: Array<readonly [typeof ADDRESS, number]> = [];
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
		restoreReadback: ({ id }) => {
			const lane = history.present.automationLanes.find(candidate => candidate.id === id);
			assert.ok(lane);
			assert.deepEqual(lane.address, ADDRESS);
			const value = evaluateAutomationLaneAtFrameV21(lane, authority.positionFrame, { sampleRate: authority.sampleRate });
			readback.push([ADDRESS, value]);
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
		readback,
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

function createFixture(
	options: Readonly<{ readonly commitFailure?: unknown; readonly restoreFailure?: unknown }> = {},
) {
	const project = projectFixture();
	const lane = project.automationLanes[0]!;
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
	const commits: AudioEditorCommand[] = [];
	let targetAvailable = true;
	let targetLocked = false;
	let restores = 0;
	const coordinator = createSoundscaperAutomationSession({
		captureAuthority: () => authority,
		resolveTarget: (laneId) => targetAvailable && laneId === lane.id ? {
			lane,
			descriptor: stripParameterDescriptor(lane.address),
			controlValue: 0.5,
			locked: targetLocked,
		} : null,
		commit: (command) => {
			commits.push(command as AudioEditorCommand);
			if (options.commitFailure !== undefined) throw options.commitFailure;
			return command;
		},
		restoreReadback: () => {
			restores += 1;
			if (options.restoreFailure !== undefined) throw options.restoreFailure;
		},
	});
	const original = structuredClone(authority);
	return {
		authority,
		commits,
		coordinator,
		get restores() { return restores; },
		get targetAvailable() { return targetAvailable; },
		set targetAvailable(value: boolean) { targetAvailable = value; },
		get targetLocked() { return targetLocked; },
		set targetLocked(value: boolean) { targetLocked = value; },
		reset() {
			coordinator.resetProject();
			Object.assign(authority, structuredClone(original));
			commits.length = 0;
			restores = 0;
			targetAvailable = true;
			targetLocked = false;
			coordinator.synchronize();
		},
	};
}

function projectFixture() {
	return createSoundscaperProject({
		id: 'automation-session-project',
		title: 'Automation session project',
		now: NOW,
		tracks: [createAudioTrack({ id: 'voice', name: 'Voice', clipIds: [] })],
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
