/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioEditorCommand } from '../common/editor/commands/protocol.ts';
import { isImmutableDataTree } from '../common/editor/immutable-data-tree.ts';
import {
	createSoundscaperProductionHistory,
	cloneSoundscaperProductionHistory,
	executeSoundscaperProductionCommand,
	redoSoundscaperProductionCommand,
	undoSoundscaperProductionCommand,
	validateSoundscaperProductionHistory,
	type SoundscaperProductionHistoryRevision,
	type SoundscaperProductionHistoryState,
	collapseSoundscaperProductionHistory,
	rollbackSoundscaperProductionHistory,
} from './editor-project-production-history.ts';
import {
	applyAdmittedSoundscaperProjectCommand,
	snapshotSoundscaperProjectCommand,
	type SoundscaperProjectCommand,
	type SoundscaperProjectCommandOptions,
} from './editor-project-commands.ts';
import {
	cloneAdmittedSoundscaperProject,
	cloneSoundscaperProject,
	cloneSoundscaperProjectForRestore,
	type SoundscaperProject,
} from './editor-project.ts';
import { validateSoundscaperProject } from './editor-project-validation.ts';

export interface SoundscaperProjectHistoryEntry {
	readonly project: SoundscaperProject;
	readonly command: SoundscaperProjectCommand;
	/** Where the playhead sat before the command this entry undoes. */
	readonly playheadFrame?: number;
}

export interface SoundscaperProjectHistory {
	readonly limit: number;
	readonly present: SoundscaperProject;
	readonly undoStack: readonly SoundscaperProjectHistoryEntry[];
	readonly redoStack: readonly SoundscaperProjectHistoryEntry[];
	/** Entries the limit has pushed off the bottom, so a macro depth survives them. */
	readonly dropped: number;
	/** Where the playhead belongs for the present document, once a caller says. */
	readonly playheadFrame?: number;
}

const asBaseline = (state: SoundscaperProductionHistoryState): SoundscaperProjectHistory => (
	state as unknown as SoundscaperProjectHistory
);

const validatedProjectSnapshots = new WeakSet<object>();

function validateHistoryProject(project: unknown): void {
	if (project && typeof project === 'object' && validatedProjectSnapshots.has(project)) return;
	if (validateSoundscaperProject(project) && Object.isFrozen(project) && isImmutableDataTree(project)) {
		// The session can share frozen snapshots across successive histories.
		validatedProjectSnapshots.add(project);
	}
}

/** Soundscaper history bound to the baseline document authority. */
const BASELINE: SoundscaperProductionHistoryRevision = {
	label: 'Soundscaper',
	validateProject: validateHistoryProject,
	cloneProject: (project) => cloneSoundscaperProject(project) as unknown as Record<string, unknown>,
	cloneAdmittedProject: (project) => cloneAdmittedSoundscaperProject(project as SoundscaperProject) as unknown as Record<string, unknown>,
	cloneProjectForRestore: cloneSoundscaperProjectForRestore,
	snapshotCommand: (command) => snapshotSoundscaperProjectCommand(command) as AudioEditorCommand,
	applyCommand: (project, command, options) => (
		applyAdmittedSoundscaperProjectCommand(project as SoundscaperProject, command, options) as unknown as Record<string, unknown>
	),
};

export function createSoundscaperProjectHistory(
	project: unknown,
	options: Readonly<{ limit?: number }> = {},
): SoundscaperProjectHistory {
	return asBaseline(createSoundscaperProductionHistory(project, BASELINE, options));
}

export function validateSoundscaperProjectHistory(
	history: SoundscaperProjectHistory | unknown,
): history is SoundscaperProjectHistory {
	validateSoundscaperProductionHistory(history, BASELINE);
	return true;
}

export function cloneSoundscaperProjectHistory(
	history: SoundscaperProjectHistory | unknown,
): SoundscaperProjectHistory {
	return asBaseline(cloneSoundscaperProductionHistory(history, BASELINE));
}

export function executeSoundscaperProjectCommand(
	history: SoundscaperProjectHistory | unknown,
	command: unknown,
	options: SoundscaperProjectCommandOptions = {},
): SoundscaperProjectHistory {
	return asBaseline(executeSoundscaperProductionCommand(history, command, BASELINE, options));
}

export function undoSoundscaperProjectCommand(
	history: SoundscaperProjectHistory | unknown,
	options: SoundscaperProjectCommandOptions = {},
): SoundscaperProjectHistory {
	return asBaseline(undoSoundscaperProductionCommand(history, BASELINE, options));
}

export function redoSoundscaperProjectCommand(
	history: SoundscaperProjectHistory | unknown,
	options: SoundscaperProjectCommandOptions = {},
): SoundscaperProjectHistory {
	return asBaseline(redoSoundscaperProductionCommand(history, BASELINE, options));
}

export function collapseSoundscaperProjectHistory(
	history: SoundscaperProjectHistory | unknown,
	depth: number,
	command: Parameters<typeof collapseSoundscaperProductionHistory>[2],
	checkpoint?: SoundscaperProjectHistory,
): SoundscaperProjectHistory {
	return asBaseline(collapseSoundscaperProductionHistory(history, depth, command, BASELINE,
		checkpoint as unknown as SoundscaperProductionHistoryState | undefined));
}

export function rollbackSoundscaperProjectHistory(
	history: SoundscaperProjectHistory | unknown,
	depth: number,
	options: SoundscaperProjectCommandOptions = {},
	checkpoint?: SoundscaperProjectHistory,
): SoundscaperProjectHistory {
	return asBaseline(rollbackSoundscaperProductionHistory(history, depth, BASELINE, options,
		checkpoint as unknown as SoundscaperProductionHistoryState | undefined));
}
