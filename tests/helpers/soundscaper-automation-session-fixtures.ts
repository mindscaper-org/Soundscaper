/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioEditorCommand } from '../../src/common/editor/commands/protocol.ts';
import { stripParameterDescriptor } from '../../src/common/editor/effect-parameter-descriptors.ts';
import { createAudioTrack } from '../../src/common/editor/project-media-factory.ts';
import {
	createSoundscaperAutomationSession,
	type SoundscaperAutomationAuthority,
	type SoundscaperAutomationGestureToken,
	type SoundscaperAutomationPreview,
	type SoundscaperAutomationSession,
} from '../../src/soundscaper/editor-automation-session.ts';
import { createSoundscaperProject, type SoundscaperProject } from '../../src/soundscaper/editor-project.ts';

export const AUTOMATION_FIXTURE_NOW = '2026-08-14T12:00:00.000Z';
const ADDRESS = Object.freeze({
	kind: 'strip' as const,
	strip: Object.freeze({ kind: 'track' as const, id: 'voice' }),
	parameterId: 'gain' as const,
});

export interface MutableAuthority extends SoundscaperAutomationAuthority {
	projectId: string | null;
	projectRevision: number | null;
	readOnly: boolean;
	lockReadOnly: boolean;
	transportState: string;
	positionFrame: number;
	sampleRate: number;
	tempoMap?: SoundscaperAutomationAuthority['tempoMap'];
}

export function armWritingGesture<Result>(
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

export function createFixture(
	options: Readonly<{
		commitFailure?: unknown;
		afterCommit?: (authority: MutableAuthority) => void;
		preview?: (preview: SoundscaperAutomationPreview) => void;
		restoreFailure?: unknown;
		project?: SoundscaperProject;
	}> = {},
) {
	const project = options.project ?? projectFixture();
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
			options.afterCommit?.(authority);
			if (options.commitFailure !== undefined) throw options.commitFailure;
			return command;
		},
		...(options.preview ? { preview: options.preview } : {}),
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

export function projectFixture() {
	return createSoundscaperProject({
		id: 'automation-session-project',
		title: 'Automation session project',
		now: AUTOMATION_FIXTURE_NOW,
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
