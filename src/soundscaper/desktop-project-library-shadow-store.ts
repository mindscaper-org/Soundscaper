/* SPDX-License-Identifier: AGPL-3.0-only */

import type { SoundscaperDesktopDeleteIntentStore } from './desktop-project-library-delete-intents.ts'
import type { SoundscaperDesktopFreezeStore } from './desktop-project-library-freeze-media.ts'
import type { SoundscaperDesktopRawShadowProjectStore } from './desktop-project-library-renderer-catalog.ts'
import { inheritedData, ownData } from './desktop-project-library-renderer-validation.ts'
import type { SoundscaperProject } from './editor-project-validation.ts'

export interface SoundscaperDesktopProjectLibraryShadowStore extends
	SoundscaperDesktopFreezeStore, SoundscaperDesktopRawShadowProjectStore {
	readonly databaseName: string
	loadProject(projectId: string, options?: Readonly<{ signal?: AbortSignal }>): PromiseLike<unknown> | unknown
	getStatus(): unknown
	readonly projectRepository: SoundscaperDesktopRawShadowProjectStore['projectRepository'] & Readonly<{
		createForScapeImportIfAbsent(project: SoundscaperProject): PromiseLike<unknown> | unknown
		saveIfCurrent(
			expected: SoundscaperProject,
			project: SoundscaperProject,
		): PromiseLike<unknown> | unknown
	}>
	readonly settingsRepository: SoundscaperDesktopDeleteIntentStore
	readonly linkedOriginalStoreService: Readonly<{
		deleteProject<Value>(projectId: string, operation: () => PromiseLike<Value> | Value): Promise<Value>
	}>
}

export function assertShadowStore(value: unknown): asserts value is SoundscaperDesktopProjectLibraryShadowStore {
	if (!value || typeof value !== 'object') throw new TypeError('The exact Soundscaper baseline shadow store is required.')
	const repository = ownData(value, 'projectRepository', 'Soundscaper baseline shadow store')
	const settings = ownData(value, 'settingsRepository', 'Soundscaper baseline shadow store')
	const lifecycle = ownData(value, 'linkedOriginalStoreService', 'Soundscaper baseline shadow store')
	if (!repository || typeof repository !== 'object' || !settings || typeof settings !== 'object'
		|| !lifecycle || typeof lifecycle !== 'object') {
		throw new TypeError('The exact Soundscaper baseline shadow repositories are required.')
	}
	for (const method of ['deleteExact', 'createForScapeImportIfAbsent', 'saveIfCurrent'] as const) {
		if (typeof inheritedData(repository, method) !== 'function') {
			throw new TypeError(`The Soundscaper baseline shadow project repository requires ${method}.`)
		}
	}
	for (const method of ['putIfAbsent', 'deleteIfCurrent', 'listByPrefix'] as const) {
		if (typeof inheritedData(settings, method) !== 'function') {
			throw new TypeError(`The Soundscaper baseline settings repository requires ${method}.`)
		}
	}
	for (const method of [
		'loadProject', 'getStatus', 'getSourceMetadata', 'readSourceChunks',
		'beginSourceWrite', 'discardSourceIfCurrent',
	] as const) {
		if (typeof inheritedData(value, method) !== 'function') {
			throw new TypeError(`The Soundscaper baseline shadow store requires ${method}.`)
		}
	}
	if (typeof inheritedData(lifecycle, 'deleteProject') !== 'function'
		|| typeof ownData(value, 'databaseName', 'Soundscaper baseline shadow store') !== 'string') {
		throw new TypeError('The exact Soundscaper baseline shadow lifecycle is required.')
	}
}
