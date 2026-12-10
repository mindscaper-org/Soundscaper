/* SPDX-License-Identifier: AGPL-3.0-only */

import { createLocalizedError } from '../../../../../i18n/presentation-message.ts'; import { hasProjectBinMediaAuthority } from '../../../../project-schema-version.ts';

import { createAddSourceCommand } from '../../../../commands/factories.ts';
import type { AudioEditorCommand, CommandObject } from '../../../../commands/protocol.ts';
import type { ImportBusyClaim } from '../../../shared/import-busy-state.ts';
import {
	isCurrentAssertion,
	type EditorControllerLifetime,
	type EditorProjectToken,
	type EditorTaskScope,
} from '../../../shared/lifecycle.ts';
import {
	findProjectBinClip,
	findProjectBinSource,
	projectBinClips,
	projectBinMediaKind,
	type ProjectBinClip,
	type ProjectBinMediaKind,
	type ProjectBinCopy,
	type ProjectBinDocumentSnapshot,
	type ProjectBinImportResult,
	type ProjectBinProject,
	type ProjectBinReplacementEntry,
	type ProjectBinReplacementPreparation,
	type ProjectBinReplacementShortfallMode,
	type ProjectBinSource,
} from '../../project-bin-types.ts';
import { projectBinReplacementShortensClip } from './project-bin-runtime.ts';
import { claimProtectedSources } from '../protected-source-claims.ts';
import { replacementSelectionChange } from './project-bin-replacement-selection.ts';

const PROJECT_BIN_REPLACEMENT_TASK = 'project-bin-replacement';

interface ReplacementStage {
	readonly projectId: string;
	readonly baseProject: ProjectBinProject;
	readonly clipId: string;
	readonly replacements: readonly ProjectBinReplacementEntry[];
	readonly sources: readonly ProjectBinSource[];
	readonly templates: readonly ProjectBinClip[];
	readonly releaseProtection: () => void;
}

export interface ProjectBinStoragePort {
	deleteSource(sourceId: string): Promise<unknown>;
	deleteMediaAsset?(sourceId: string): Promise<unknown>;
}

export interface ProjectBinCachePort {
	delete(sourceId: string): boolean;
}

export interface ProjectBinChunkProviderCachePort extends Map<string, unknown> {
	drain(): PromiseLike<void> | void;
}

export interface ProjectBinReplacementDependencies {
	readonly lifetime: EditorControllerLifetime;
	readonly copy: Pick<ProjectBinCopy, 'audioClipNotFound' | 'projectBinReplacementIncompatible'>;
	/** Shared with project retention so staged imports remain live until settlement. */
	readonly protectedSourceIds: Set<string>;
	readonly sourceBuffers: ProjectBinCachePort;
	readonly sourcePeaks: ProjectBinCachePort;
	readonly missingSourceIds: ProjectBinCachePort;
	readonly store: ProjectBinStoragePort;
	createId(prefix: string): string;
	captureProject(): EditorProjectToken;
	assertProject(token: EditorProjectToken): void;
	getProject(): ProjectBinProject;
	editingBlocked(): boolean;
	commit(command: AudioEditorCommand): unknown;
	captureActiveDocument(): ProjectBinDocumentSnapshot;
	restoreActiveDocument(snapshot: ProjectBinDocumentSnapshot): void;
	readonly replacementSaves: {
		suspendProject(projectId: string): void;
		resumeProject(projectId: string): void;
		drain(): Promise<unknown>;
	};
	setImporting(importing: boolean): void;
	claimImporting?(): ImportBusyClaim;
	importProjectBinFile(
		file: unknown,
		options: Readonly<{ signal: AbortSignal }>,
	): Promise<ProjectBinImportResult | null>;
	awaitVideoSourceActivation?(sourceId: string, options: Readonly<{ signal: AbortSignal }>): Promise<void>;
	updateSelection?(command: Extract<AudioEditorCommand, { type: 'selection/set' }>): unknown;
	setSelectedClipId?(clipId: string | null): void;
	setSelectedTrackId?(trackId: string | null): void;
	projectChanged(): void;
	publish(): void;
	revokeVideoVisual(sourceId: string): PromiseLike<unknown> | unknown;
	retireSourceChunkProvider(sourceId: string): PromiseLike<void> | void;
}

export interface ProjectBinReplacementService {
	prepareProjectBinReplacement(clipId: string, file: unknown): Promise<ProjectBinReplacementPreparation | null>;
	applyProjectBinReplacement(token: string, shortfallMode?: ProjectBinReplacementShortfallMode): string | null;
	cancelProjectBinReplacement(token: string): Promise<boolean>;
	cancelAllProjectBinReplacements(): Promise<void>;
}

export function createProjectBinReplacementService(
	dependencies: ProjectBinReplacementDependencies,
): Readonly<ProjectBinReplacementService> {
	const stages = new Map<string, ReplacementStage>();
	const retiringStages = new Set<Promise<void>>();
	const assertCurrent = (task: EditorTaskScope, projectToken: EditorProjectToken): void => {
		task.assertCurrent();
		dependencies.assertProject(projectToken);
	};

	return Object.freeze({
		prepareProjectBinReplacement,
		applyProjectBinReplacement,
		cancelProjectBinReplacement,
		cancelAllProjectBinReplacements,
	});

	async function prepareProjectBinReplacement(
		clipId: string,
		file: unknown,
	): Promise<ProjectBinReplacementPreparation | null> {
		dependencies.lifetime.assertActive();
		if (!file || dependencies.editingBlocked()) return null;
		const baseDocument = dependencies.captureActiveDocument();
		const baseProject = baseDocument.project;
		const target = findProjectBinClip(baseProject, clipId);
		if (!target) throw createLocalizedError(Error, dependencies.copy, 'audioClipNotFound');
		if (target.kind === 'image') throw new Error('Image items require their image replacement action.');
		const projectToken = dependencies.captureProject();
		const task = dependencies.lifetime.startTask(PROJECT_BIN_REPLACEMENT_TASK);
		let restored = false;
		let importedDocument: ProjectBinProject | null = null;
		let importedHistory: unknown;
		let releaseProtection = (): void => undefined;
		let protectionTransferred = false;
		let saveSuspended = false;
		const importing = dependencies.claimImporting?.();
		if (!importing) dependencies.setImporting(true);
		try {
			// The candidate is temporarily active while its exact video timing is prepared.
			dependencies.replacementSaves.suspendProject(baseProject.id);
			saveSuspended = true;
			dependencies.publish();
			await dependencies.replacementSaves.drain().catch(() => undefined);
			assertCurrent(task, projectToken);
			const result = await dependencies.importProjectBinFile(file, { signal: task.signal });
			assertCurrent(task, projectToken);
			const importedProject = dependencies.getProject();
			importedDocument = importedProject;
			const importedCheckpoint = dependencies.captureActiveDocument();
			importedHistory = importedCheckpoint.history;
			if (!result) {
				restoreBaseDocument(baseDocument);
				return null;
			}
			const importedClip = findProjectBinClip(importedProject, result.clipId);
			const importedItemClips = importedClip && hasProjectBinMediaAuthority(importedProject)
				? projectBinClips(importedProject).filter((clip) => clip.binItemId === importedClip.binItemId)
				: importedClip ? [importedClip] : [];
			const targetItemClips = hasProjectBinMediaAuthority(baseProject)
				? projectBinClips(baseProject).filter((clip) => clip.binItemId === target.binItemId)
				: [target];
			const importedKinds = importedItemClips.map(projectBinMediaKind).sort();
			const targetKinds = targetItemClips.map(projectBinMediaKind).sort();
			const importedSources = importedItemClips
				.map((clip) => findProjectBinSource(importedProject, clip.sourceId))
				.filter((source): source is ProjectBinSource => Boolean(source));
			releaseProtection = claimProtectedSources(importedSources.map(source => source.id), dependencies.protectedSourceIds);
			try {
				for (const source of importedSources) if (source.kind === 'video') {
					await dependencies.awaitVideoSourceActivation?.(source.id, { signal: task.signal });
					assertCurrent(task, projectToken);
					const current = dependencies.captureActiveDocument();
					if (current.project !== importedProject || current.history !== importedHistory) {
						throw new DOMException('The project changed during video replacement preparation.', 'AbortError');
					}
				}
			} catch (error) {
				try {
					if (isCurrentAssertion(() => { dependencies.lifetime.assertActive(); dependencies.assertProject(projectToken); })) {
						const latestCheckpoint = dependencies.captureActiveDocument(), latest = latestCheckpoint.project;
						const ownsImported = latest === importedProject && latestCheckpoint.history === importedHistory;
						const selection = !ownsImported && dependencies.updateSelection
							? replacementSelectionChange(baseProject, importedCheckpoint, latestCheckpoint) : null;
						if (ownsImported || selection) {
							restoreBaseDocument(baseDocument);
							if (selection) {
								dependencies.updateSelection?.(selection);
								dependencies.setSelectedClipId?.(selection.clipIds?.[0] ?? null);
								dependencies.setSelectedTrackId?.(selection.trackIds?.[0] ?? null);
								dependencies.publish();
							}
						}
					}
				} finally {
					const retained = new Set(dependencies.getProject().sources.map(source => source.id));
					await discardImportedReplacement(importedSources.filter(source => !retained.has(source.id)));
				}
				throw error;
			}
			restoreBaseDocument(baseDocument);
			if (!sameKinds(importedKinds, targetKinds) || importedSources.length !== targetItemClips.length) {
				await discardImportedReplacement(importedSources);
				assertCurrent(task, projectToken);
				throw createLocalizedError(Error, { projectBinReplacementIncompatible: dependencies.copy.projectBinReplacementIncompatible
					|| 'The replacement file is not compatible with this Project Bin item.' }, 'projectBinReplacementIncompatible');
			}
			const importedByKind = new Map(importedItemClips.map((clip) => [projectBinMediaKind(clip), clip]));
			const replacements = targetItemClips.map((clip): ProjectBinReplacementEntry => ({
				oldSourceId: clip.sourceId,
				newSourceId: requireImportedKind(importedByKind, projectBinMediaKind(clip)).sourceId,
			}));
			const newSourceByOldId = new Map(replacements.map((entry) => [
				entry.oldSourceId,
				findProjectBinSource(importedProject, entry.newSourceId),
			]));
			const sourceIds = new Set(replacements.map((entry) => entry.oldSourceId));
			const affectedClips = [...baseProject.clips, ...projectBinClips(baseProject)]
				.filter((clip) => sourceIds.has(clip.sourceId));
			const shortenedClipIds = affectedClips.filter((clip) => {
				const oldSource = findProjectBinSource(baseProject, clip.sourceId);
				const newSource = newSourceByOldId.get(clip.sourceId);
				if (!oldSource || !newSource) return true;
				return projectBinReplacementShortensClip(baseProject, clip, oldSource, newSource);
			}).map((clip) => clip.id);
			assertCurrent(task, projectToken);
			const token = dependencies.createId('project-bin-replacement');
			stages.set(token, Object.freeze({
				projectId: baseProject.id,
				baseProject,
				clipId,
				replacements: Object.freeze(replacements),
				sources: Object.freeze(importedSources),
				templates: Object.freeze(importedItemClips),
				releaseProtection,
			}));
			protectionTransferred = true;
			return Object.freeze({
				token,
				requiresChoice: shortenedClipIds.some((id) => baseProject.clips.some((clip) => clip.id === id)),
				shortenedClipIds: Object.freeze(shortenedClipIds),
			});
		} finally {
			try {
				if (!protectionTransferred) releaseProtection();
				if (!restored && taskOwnsWork(task)) {
					const projectIsCurrent = isCurrentAssertion(() => dependencies.assertProject(projectToken));
					if (projectIsCurrent && (importedDocument === null || dependencies.getProject() === importedDocument
						&& dependencies.captureActiveDocument().history === importedHistory)) restoreBaseDocument(baseDocument);
					else {
						finishImporting();
						if (projectIsCurrent) dependencies.projectChanged();
					}
				}
			} finally {
				resumeProjectSaves();
				task.finish();
			}
		}

		function restoreBaseDocument(snapshot: ProjectBinDocumentSnapshot): void {
			dependencies.restoreActiveDocument(snapshot);
			finishImporting();
			dependencies.projectChanged();
			dependencies.publish();
			restored = true;
		}
		function finishImporting(): void {
			resumeProjectSaves();
			if (importing) importing.finish();
			else dependencies.setImporting(false);
		}
		function resumeProjectSaves(): void {
			if (!saveSuspended) return;
			saveSuspended = false;
			dependencies.replacementSaves.resumeProject(baseProject.id);
		}
	}

	function applyProjectBinReplacement(
		token: string,
		shortfallMode: ProjectBinReplacementShortfallMode = 'keep-spacing',
	): string | null {
		dependencies.lifetime.assertActive();
		if (dependencies.editingBlocked()) {
			void cancelProjectBinReplacement(token).catch(() => undefined);
			return null;
		}
		const stage = stages.get(token);
		if (!stage) throw new Error('The staged Project Bin replacement is no longer available.');
		const project = dependencies.getProject();
		if (project !== stage.baseProject || project.id !== stage.projectId) {
			void cancelProjectBinReplacement(token).catch(() => undefined);
			throw new Error('The project changed before the replacement could be applied.');
		}
		const commands: AudioEditorCommand[] = [
			...stage.sources.map((source) => createAddSourceCommand({ ...source })),
			{
				type: 'project-bin/replace-media',
				clipId: stage.clipId,
				replacements: stage.replacements,
				templates: stage.templates.map(toCommandObject),
				shortfallMode,
			},
		];
		try { dependencies.commit({ type: 'batch', commands }); }
		catch (error) {
			void cancelProjectBinReplacement(token).catch(() => undefined);
			throw error;
		}
		stages.delete(token);
		stage.releaseProtection();
		return stage.clipId;
	}

	async function cancelProjectBinReplacement(token: string): Promise<boolean> {
		const stage = stages.get(token);
		if (!stage) return false;
		stages.delete(token);
		const retirement = discardImportedReplacement(stage.sources, stage.releaseProtection);
		retiringStages.add(retirement);
		try { await retirement; }
		finally { retiringStages.delete(retirement); }
		return true;
	}

	async function cancelAllProjectBinReplacements(): Promise<void> {
		dependencies.lifetime.cancelTask(PROJECT_BIN_REPLACEMENT_TASK);
		for (const token of [...stages.keys()]) await cancelProjectBinReplacement(token);
		await Promise.all(retiringStages);
	}

	async function discardImportedReplacement(
		sources: readonly ProjectBinSource[],
		releaseProtection?: () => void,
	): Promise<void> {
		try {
			for (const source of sources) {
				if (source.kind === 'video') {
					try {
						await dependencies.revokeVideoVisual(source.id);
					} catch {
						// Continue retiring the remaining runtime and persisted staging state.
					}
				}
			}
			for (const source of sources) {
				try {
					await dependencies.retireSourceChunkProvider(source.id);
				} catch {
					// Continue deleting the unreferenced replacement after runtime teardown failed.
				}
			}
			for (const source of sources) {
				dependencies.sourceBuffers.delete(source.id);
				dependencies.sourcePeaks.delete(source.id);
				dependencies.missingSourceIds.delete(source.id);
			}
			for (const source of sources) {
				if (source.kind === 'video') {
					try {
						await dependencies.store.deleteMediaAsset?.(source.id);
					} catch {
						// Replacement staging is best-effort cleanup of an unreferenced asset.
					}
				} else {
					try {
						await dependencies.store.deleteSource(source.id);
					} catch {
						// Replacement staging is best-effort cleanup of an unreferenced source.
					}
				}
			}
		} finally { releaseProtection?.(); }
	}
}

function requireImportedKind(
	clips: ReadonlyMap<ProjectBinMediaKind, ProjectBinClip>,
	kind: ProjectBinMediaKind,
): ProjectBinClip {
	const clip = clips.get(kind);
	if (!clip) throw new Error(`The imported Project Bin item is missing its ${kind} clip.`);
	return clip;
}

function sameKinds(first: readonly string[], second: readonly string[]): boolean {
	return first.length === second.length && first.every((kind, index) => kind === second[index]);
}

function taskOwnsWork(task: EditorTaskScope): boolean {
	return isCurrentAssertion(() => task.assertCurrent());
}

function toCommandObject(clip: ProjectBinClip): CommandObject {
	return { ...clip };
}
