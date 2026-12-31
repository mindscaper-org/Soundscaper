/* SPDX-License-Identifier: AGPL-3.0-only */

import { resolveSoundscaperDesktopProjectRecoveryBridge, soundscaperDesktopRecoveryCandidateKey } from './desktop-project-recovery-bridge.ts';
import { raceAbortableRead } from '../common/foundation/abort-race.ts';
import type { TemporaryProjectPruneResult, TemporaryProjectStore } from '../common/editor/controller/document/project-file-saving-composition.ts';
import type { FileSizeWarningOptions } from '../common/editor/controller/shared/file-size-warning.ts';
import { admitSoundscaperDesktopStorePublication, prepareSoundscaperDesktopStorePublication } from './desktop-project-library-publication-warning.ts';
import { assertSoundscaperDesktopMediaPublicationCurrent } from './desktop-project-library-freeze-size-warning.ts';
import { soundscaperProjectTitleWithSuffix } from './editor-project-copy-title.ts';
import {
	ProjectDuplicationIndeterminateError,
} from '../common/editor/storage/project-duplication.ts';
import { projectPublicationWarningOptions } from '../common/editor/storage/project-publication-options.ts';
import type { ProjectRecoveryCandidate, ProjectRecoverySummary } from '../common/editor/storage/project-recovery-repository.ts';
import {
	createProjectStoreId,
	reportDesktopProjectLocalCleanupError,
} from '../common/editor/storage/project-store-defaults.ts';
import type { LinkedOriginalStoreService } from '../common/editor/storage/linked-original-store-service.ts';
import type { LocalStoreClearOptions } from '../common/editor/storage/linked-original-clear-admission.ts';
import { SUBPROJECT_LIBRARY_SETTING } from '../common/editor/subproject-library-setting.ts';
import { SOUNDSCAPER_DESKTOP_DELETE_INTENT_SETTING_PREFIX } from './desktop-project-library-delete-intents.ts';
import type { EditorProjectRuntimeProfile } from '../common/editor/project-runtime-profile.ts';
import {
	assertSoundscaperProjectProfile,
	soundscaperProjectClone,
} from './editor-project-profile.ts';
import type {
	SoundscaperProject,
} from './editor-project-validation.ts';
import { soundscaperProjectStoreAuthority } from './editor-project-store.ts';
import { MAXIMUM_DESKTOP_PROJECT_TITLE_BYTES } from './editor-project-copy-title.ts';
import type { SoundscaperProjectRecoverySelection } from './editor-project-recovery-types.ts';
import type {
	SoundscaperNativePluginStateBody,
} from './editor-native-plugin-state.ts';
import {
	assertSoundscaperDesktopProjectLibraryRendererComposition,
	SoundscaperDesktopProjectLibraryCommittedError,
	SoundscaperDesktopProjectLibraryIndeterminateError,
	type SoundscaperDesktopProjectLibraryRenderer,
} from './desktop-project-library-renderer.ts';
import { isNonArrayObject } from '../common/foundation/non-array-object.ts';
import { isSafeIntegerInRange } from '../common/foundation/safe-integer-range.ts';
import { ownEnumerableDataDescriptor } from '../common/foundation/data-property-descriptor.ts';

export interface SoundscaperDesktopProjectStoreComposition {
	readonly localStore: SoundscaperDesktopProjectStoreLocal;
	readonly desktopProjectLibrary: SoundscaperDesktopProjectLibraryRenderer | null;
}

export interface SoundscaperDesktopProjectStoreLocal {
	readonly backend: unknown;
	readonly maximumProjectDocumentBytes?: number;
	readProjectRecoveryCandidates?(projectId: string): PromiseLike<readonly ProjectRecoveryCandidate[]>;
	listProjectRecoverySummaries?(): PromiseLike<readonly ProjectRecoverySummary[]>;
	ready(): PromiseLike<unknown>;
	estimateStorage(): PromiseLike<unknown>;
	loadProject(projectId: string, options?: Readonly<{ revision?: number; signal?: AbortSignal }> | unknown):
		PromiseLike<unknown> | unknown;
	listProjects(): PromiseLike<readonly unknown[]> | readonly unknown[];
	clear(options?: LocalStoreClearOptions): Promise<void>;
	readonly linkedOriginalStoreService: Pick<LinkedOriginalStoreService, 'deleteProject' | 'duplicateProject'>;
}

export type SoundscaperDesktopProjectStoreAdapter<Store> = Store & Readonly<{
	maximumProjectTitleBytes: typeof MAXIMUM_DESKTOP_PROJECT_TITLE_BYTES;
	prepareTemporaryProjectPrune: NonNullable<TemporaryProjectStore['prepareTemporaryProjectPrune']>;
	createProjectIfAbsent(project: unknown, options?: unknown): Promise<SoundscaperProject | null>;
	readProjectRecoveryCandidate(projectId: string, selection: SoundscaperProjectRecoverySelection): Promise<ProjectRecoveryCandidate | null>;
	readCurrentRecoveryProject(projectId: string): Promise<unknown>;
	claimProjectWriteFence(projectId: string): Promise<string>;
	saveProjectIfCurrent(expected: unknown, project: unknown, options?: unknown): Promise<SoundscaperProject | null>;
	saveProjectIfCurrentWithWriteFence(
		expected: unknown, project: unknown, token: string, options?: unknown,
	): Promise<SoundscaperProject | null>;
	restoreProjectSnapshotIfCurrent(projectId: string, expected: unknown, snapshot: unknown): Promise<false>;
	restoreProjectSnapshotIfCurrentWithWriteFence(projectId: string, expected: unknown, snapshot: unknown, token: string): Promise<false>;
	getNativePluginStateBodyMetadata(bodyId: string): Promise<Readonly<{
		byteLength: number; sha256: string;
	}> | null>;
	loadNativePluginStateBody(bodyId: string): Promise<Uint8Array | null>;
	persistNativePluginStateBody(
		bytes: Uint8Array,
		expected: Readonly<SoundscaperNativePluginStateBody>,
	): Promise<Readonly<SoundscaperNativePluginStateBody>>;
}>;

const COMPOSITION_FIELDS = ['localStore', 'desktopProjectLibrary'] as const;
const LOAD_FIELDS = ['revision', 'signal'] as const;
const SAVE_FIELDS = [
	'admitProjectPublication', 'confirmFileSizeWarning', 'signal', 'assertCurrent', 'protectedLinkedOriginalSourceReferences', 'protectedLinkedVideoSourceIds',
] as const;
const DUPLICATE_FIELDS = ['id', 'title', 'confirmFileSizeWarning', 'signal', 'assertCurrent'] as const;
const SCAPE_CREATION_FENCE_LOST = Symbol('scape-creation-fence-lost');

/** Keep web on the exact local identity; desktop receives a closed project-lifecycle overlay only. */
export function createSoundscaperDesktopProjectStoreAdapter<Store extends SoundscaperDesktopProjectStoreLocal>(
	profileValue: EditorProjectRuntimeProfile | unknown,
	compositionValue: { readonly localStore: Store; readonly desktopProjectLibrary: null },
): Store;
export function createSoundscaperDesktopProjectStoreAdapter<Store extends SoundscaperDesktopProjectStoreLocal>(
	profileValue: EditorProjectRuntimeProfile | unknown,
	compositionValue: {
		readonly localStore: Store;
		readonly desktopProjectLibrary: SoundscaperDesktopProjectLibraryRenderer;
	},
): SoundscaperDesktopProjectStoreAdapter<Store>;
export function createSoundscaperDesktopProjectStoreAdapter<Store extends SoundscaperDesktopProjectStoreLocal>(
	profileValue: EditorProjectRuntimeProfile | unknown,
	compositionValue: {
		readonly localStore: Store;
		readonly desktopProjectLibrary: SoundscaperDesktopProjectLibraryRenderer | null;
	},
): Store | SoundscaperDesktopProjectStoreAdapter<Store> {
	assertSoundscaperProjectProfile(profileValue);
	const composition = exactRecord(
		compositionValue, COMPOSITION_FIELDS, 'Soundscaper desktop  store composition',
	);
	const localStore = composition.localStore as Store;
	assertLocalStore(localStore);
	soundscaperProjectStoreAuthority(profileValue, localStore);
	const renderer = composition.desktopProjectLibrary;
	if (renderer === null) return localStore;
	assertSoundscaperDesktopProjectLibraryRendererComposition(profileValue, localStore, renderer);
	const lifecycle = ownData(localStore, 'linkedOriginalStoreService', 'Soundscaper production local store');
	if (!lifecycle || typeof lifecycle !== 'object'
		|| typeof inheritedData(lifecycle, 'deleteProject') !== 'function'
		|| typeof inheritedData(lifecycle, 'duplicateProject') !== 'function') {
		throw new TypeError('The exact Soundscaper production linked-original lifecycle is required.');
	}
	return new Proxy(localStore, proxyHandler(
		profileValue, localStore, renderer,
		lifecycle as SoundscaperDesktopProjectStoreLocal['linkedOriginalStoreService'],
	));
}

function proxyHandler<Store extends SoundscaperDesktopProjectStoreLocal>(
	profile: EditorProjectRuntimeProfile,
	localStore: Store,
	renderer: SoundscaperDesktopProjectLibraryRenderer,
	lifecycle: SoundscaperDesktopProjectStoreLocal['linkedOriginalStoreService'],
): ProxyHandler<Store> {
	const pendingDeleteCleanup = new Map<string, Promise<void> | null>();
	function resumeDeleteCleanup(projectId: string) {
		const pending = pendingDeleteCleanup.get(projectId);
		if (pending !== null) return pending;
		const cleanup = lifecycle.deleteProject(projectId, async () => {
			if (!await renderer.cleanupDeletedProject(projectId)) {
				throw new Error('The definite desktop delete cleanup tombstone is unavailable.');
			}
		}).then(async () => {
			if (!await renderer.settleDeletedProject(projectId)) {
				throw new Error('The definite desktop delete cleanup could not be settled.');
			}
			pendingDeleteCleanup.delete(projectId);
		}).catch((error: unknown) => {
			pendingDeleteCleanup.set(projectId, null);
			throw error;
		});
		pendingDeleteCleanup.set(projectId, cleanup);
		return cleanup;
	}
	function rememberCommittedDelete(projectId: string, error: unknown): boolean {
		if (!(error instanceof SoundscaperDesktopProjectLibraryCommittedError)
			|| error.operation !== 'delete' || error.projectId !== projectId) return false;
		if (!pendingDeleteCleanup.has(projectId)) pendingDeleteCleanup.set(projectId, null);
		reportDesktopProjectLocalCleanupError();
		return true;
	}
	async function deleteExactProject(projectId: string, remove: () => Promise<boolean>) {
		try {
			return await lifecycle.deleteProject(projectId, async () => {
				if (!await remove()) throw SCAPE_CREATION_FENCE_LOST;
				return true;
			});
		} catch (error) {
			if (error === SCAPE_CREATION_FENCE_LOST) return false;
			rememberCommittedDelete(projectId, error);
			throw error;
		}
	}
	function deleteProjectSnapshot(projectValue: unknown) {
		const project = soundscaperProjectClone(profile, projectValue);
		return deleteExactProject(String(project.id), () => renderer.deleteProjectIfCurrent(project));
	}
	async function prepareTemporaryProjectPrune() {
		const { metadataRevision, projects } = await renderer.observePruneCatalog();
		const remaining = new Set(projects.map(({ id }) => id));
		// Only a delete acknowledged by this plan can advance its catalog revision.
		let expectedMetadataRevision = metadataRevision;
		let stale = false;
		return Object.freeze({ projects, async deleteIfCurrent(projectId: string, canDelete: () => boolean): Promise<TemporaryProjectPruneResult> {
			if (stale) return 'stale-catalog';
			if (!remaining.delete(projectId) || !canDelete()) return 'skipped';
			const deleted = await deleteExactProject(projectId, async () => {
				const result = await renderer.deleteAtCatalogRevision(projectId, expectedMetadataRevision, canDelete);
				if (result === 'stale-catalog') stale = true;
				return result === 'deleted';
			});
			if (deleted) {
				expectedMetadataRevision += 1;
				return 'deleted';
			}
			return stale ? 'stale-catalog' : 'skipped';
		} });
	}
	async function recoveryCandidates(projectId: string, selection?: SoundscaperProjectRecoverySelection) {
		const bridge = resolveSoundscaperDesktopProjectRecoveryBridge();
		const revision = selection?.revision;
		if (typeof bridge?.readProjectRecoveryCandidate === 'function'
			&& typeof revision === 'number' && isSafeIntegerInRange(revision, 0)
			&& selection?.key === soundscaperDesktopRecoveryCandidateKey(projectId, revision)) {
			const current = await bridge.readProjectRecoveryCandidate(projectId, revision);
			return current ? [current] : [];
		}
		const local = await localStore.readProjectRecoveryCandidates?.(projectId) ?? [];
		const native = await bridge?.readProjectRecoveryCandidates(projectId) ?? [];
		return [...native, ...local].sort((left, right) => (right.revision ?? -1) - (left.revision ?? -1));
	}
	const overrides = Object.freeze({
		maximumProjectTitleBytes: MAXIMUM_DESKTOP_PROJECT_TITLE_BYTES,
		listProjects: () => renderer.listProjects(),
		prepareTemporaryProjectPrune,
		readProjectRecoveryCandidates: (projectId: string) => recoveryCandidates(projectId),
		readProjectRecoveryCandidate: async (projectId: string, selection: SoundscaperProjectRecoverySelection) =>
			(await recoveryCandidates(projectId, selection)).find(({ key }) => key === selection.key) ?? null,
		readCurrentRecoveryProject: async (projectId: string) => {
			const native = resolveSoundscaperDesktopProjectRecoveryBridge();
			if (!native) return renderer.readProject(projectId);
			const current = (await native.readProjectRecoveryCandidates(projectId)).find(({ kind }) => kind === 'current');
			return current?.diagnostic ? null : current?.project ?? null;
		},
		listProjectRecoverySummaries: async () => {
			const local = await localStore.listProjectRecoverySummaries?.() ?? [];
			const native = await resolveSoundscaperDesktopProjectRecoveryBridge()?.listProjectRecoverySummaries() ?? [];
			const summaries = new Map<string, ProjectRecoverySummary>();
			for (const row of local) summaries.set(row.id, row);
			for (const row of native) summaries.set(row.id, row);
			return [...summaries.values()];
		},
		loadProject: async (projectId: string, optionsValue: unknown = {}) => {
			const options = loadOptions(optionsValue);
			if (options.revision !== undefined) return localStore.loadProject(projectId, options);
			const project = await renderer.readProject(projectId, options.signal ? { signal: options.signal } : {});
			if (project !== null) return project;
			if (pendingDeleteCleanup.has(projectId)) {
				await raceAbortableRead(() => resumeDeleteCleanup(projectId), options.signal, 'immediate');
			}
			return null;
		},
		saveProject: async (projectValue: unknown, optionsValue: unknown = {}) => {
			const options = saveOptions(optionsValue);
			const project = await prepareSoundscaperDesktopStorePublication(localStore, profile, projectValue, options);
			return renderer.publishProject({ project });
		},
		saveProjectIfCurrent: async (
			expectedValue: unknown,
			projectValue: unknown,
			optionsValue: unknown = {},
		) => {
			const options = saveOptions(optionsValue);
			const project = await prepareSoundscaperDesktopStorePublication(localStore, profile, projectValue, options, { expectedProject: expectedValue });
			return renderer.publishProjectIfCurrent(undefined, project);
		},
		claimProjectWriteFence: (projectId: string) => renderer.claimProjectWriteFence(projectId),
		saveProjectIfCurrentWithWriteFence: async (
			expectedValue: unknown, projectValue: unknown, token: string, optionsValue: unknown = {},
		) => {
			const options = saveOptions(optionsValue);
			const project = await prepareSoundscaperDesktopStorePublication(localStore, profile, projectValue, options, { expectedProject: expectedValue });
			return renderer.publishProjectIfCurrentWithWriteFence(undefined, project, token);
		},
		// Desktop main cannot be rewound through its shadow-only repository,
		// so rollback is conservatively refused.
		restoreProjectSnapshotIfCurrent: async (
			_projectId: string, _expected: unknown, _snapshot: unknown,
		) => false as const,
		restoreProjectSnapshotIfCurrentWithWriteFence: async (
			_projectId: string, _expected: unknown, _snapshot: unknown, _token: string,
		) => false as const,
		createProjectIfAbsent: async (projectValue: unknown, publicationOptions: unknown = {}) => {
			const project = soundscaperProjectClone(profile, projectValue);
			if (Number(project.revision) !== 0) {
				throw new Error('Soundscaper desktop  create requires fresh revision zero.');
			}
			const options = saveOptions(publicationOptions);
			const { signal, assertCurrent } = projectPublicationWarningOptions(options);
			assertCurrent?.();
			const existing = await renderer.readProject(String(project.id), { signal: signal ?? undefined, assertCurrent });
			signal?.throwIfAborted();
			assertCurrent?.();
			if (existing !== null) return null;
			const prepared = await prepareSoundscaperDesktopStorePublication(localStore, profile, project, options);
			return renderer.publishFreshProjectIfAbsent({ project: prepared });
		},
		createScapeProjectIfAbsent: async (projectValue: unknown, publicationOptions: unknown = {}) => {
			const project = await prepareSoundscaperDesktopStorePublication(localStore, profile, projectValue, publicationOptions);
			return renderer.createScapeProjectIfAbsent(project);
		},
		getNativePluginStateBodyMetadata: async (bodyId: string) => {
			const body = await renderer.readNativePluginStateMetadata(bodyId);
			return body === null ? null : Object.freeze({
				byteLength: body.byteLength,
				sha256: body.sha256,
			});
		},
		loadNativePluginStateBody: async (bodyId: string) => {
			const body = await renderer.readNativePluginState(bodyId);
			return body === null ? null : body.bytes;
		},
		persistNativePluginStateBody: async (
			bytes: Uint8Array,
			expected: Readonly<SoundscaperNativePluginStateBody>,
		) => {
			const persisted = await renderer.persistNativePluginState(bytes);
			if (persisted.bodyId !== expected.bodyId || persisted.byteLength !== expected.byteLength
				|| persisted.sha256 !== expected.sha256) {
				throw new Error('Desktop  native plug-in-state persistence changed its expected identity.');
			}
			return Object.freeze({ ...expected });
		},
		deleteProjectIfCurrent: deleteProjectSnapshot,
		deleteProjectSnapshot,
		deleteProject: async (projectId: string) => {
			try {
				await lifecycle.deleteProject(projectId, () => renderer.deleteProject(projectId));
				try {
					if (await renderer.settleDeletedProject(projectId)) return;
					throw new SoundscaperDesktopProjectLibraryCommittedError(
						'delete', projectId, new Error('The durable delete intent could not be settled.'),
					);
				} catch (error) {
					if (error instanceof SoundscaperDesktopProjectLibraryCommittedError) throw error;
					throw new SoundscaperDesktopProjectLibraryCommittedError('delete', projectId, error);
				}
			} catch (error) {
				if (!rememberCommittedDelete(projectId, error)) throw error;
			}
		},
		duplicateProject: async (sourceProjectId: string, optionsValue: unknown = {}) => {
			const options = duplicateOptions(optionsValue);
			const readOptions = { signal: options.signal ?? undefined, assertCurrent: options.assertCurrent };
			const copyProjectId = options.id ?? createProjectStoreId('project');
			const timestamp = new Date().toISOString();
			let source: SoundscaperProject | null = null;
			await assertLocalDuplicateDestinationAbsent(localStore, copyProjectId, readOptions);
			return lifecycle.duplicateProject({
				loadProject: async (projectId) => {
					source = await renderer.readProject(projectId, readOptions);
					return source;
				},
				listProjects: () => renderer.listProjects(readOptions),
				createProjectIfAbsent: async (copy) => {
					try {
						if (!source) throw new Error('An inspected desktop duplication source is required.');
						const title = options.title ? copy.title : soundscaperProjectTitleWithSuffix(String(source.title), ' copy');
						const admittedCopy = copy.title === title ? copy : { ...copy, title };
						await assertLocalDuplicateDestinationAbsent(localStore, copyProjectId, readOptions);
						const { signal, assertCurrent } = await admitSoundscaperDesktopStorePublication(localStore, profile, admittedCopy,
							{ confirmFileSizeWarning: options.confirmFileSizeWarning, signal: options.signal, assertCurrent: options.assertCurrent });
						return await renderer.duplicateProject(sourceProjectId, {
							id: String(copy.id),
							title: String(title),
							timestamp: String(copy.createdAt),
						}, { source, signal, assertCurrent });
					} catch (error) {
						if ((error instanceof SoundscaperDesktopProjectLibraryCommittedError
							|| error instanceof SoundscaperDesktopProjectLibraryIndeterminateError)
							&& error.operation === 'duplicate') {
							throw new ProjectDuplicationIndeterminateError(copyProjectId, error);
						}
						throw error;
					}
				},
			}, {
				sourceProjectId,
				copyProjectId,
				...(options.title !== undefined && { title: options.title }),
				timestamp,
			});
		},
		clear: () => localStore.clear({ preserveProjectData: true, preserveSettings: [SUBPROJECT_LIBRARY_SETTING],
			preserveSettingPrefixes: [SOUNDSCAPER_DESKTOP_DELETE_INTENT_SETTING_PREFIX] }),
		preservesProjectsOnClear: () => true,
	});
	return {
		get(target, property, receiver) {
			if (property === 'prepareProjectHandoff') return undefined;
			if (Object.hasOwn(overrides, property)) return overrides[property as keyof typeof overrides];
			const value = Reflect.get(target, property, receiver);
			return typeof value === 'function' ? value.bind(target) : value;
		},
		set: (target, property, value, receiver) => Reflect.set(target, property, value, receiver),
	};
}

async function assertLocalDuplicateDestinationAbsent(
	store: SoundscaperDesktopProjectStoreLocal,
	projectId: string,
	options: Pick<FileSizeWarningOptions, 'signal' | 'assertCurrent'>,
) {
	assertSoundscaperDesktopMediaPublicationCurrent(options);
	const existing = await store.loadProject(projectId, { signal: options.signal ?? undefined });
	assertSoundscaperDesktopMediaPublicationCurrent(options);
	if (existing !== null) {
		throw new Error('Soundscaper desktop  duplicate destination has an occupied local shadow.');
	}
}

function assertLocalStore(value: unknown): asserts value is SoundscaperDesktopProjectStoreLocal {
	if (!value || typeof value !== 'object') {
		throw new TypeError('An exact Soundscaper production local store is required.');
	}
	for (const method of ['ready', 'estimateStorage', 'loadProject', 'listProjects'] as const) {
		if (typeof inheritedData(value, method) !== 'function') {
			throw new TypeError(`The Soundscaper production local store requires ${method}.`);
		}
	}
}

function loadOptions(value: unknown): Readonly<{ revision?: number; signal?: AbortSignal }> {
	const raw = allowedRecord(value, LOAD_FIELDS, 'Soundscaper desktop  load options');
	if (raw.revision !== undefined && (!Number.isSafeInteger(raw.revision) || Number(raw.revision) < 0)) {
		throw new RangeError('The Soundscaper desktop project revision is invalid.');
	}
	if (raw.signal !== undefined && !(raw.signal instanceof AbortSignal)) {
		throw new TypeError('A Soundscaper desktop load AbortSignal is required.');
	}
	return Object.freeze({
		...(raw.revision !== undefined && { revision: Number(raw.revision) }),
		...(raw.signal !== undefined && { signal: raw.signal }),
	});
}

function saveOptions(value: unknown): Record<string, unknown> {
	return allowedRecord(value, SAVE_FIELDS, 'Soundscaper desktop  save options');
}

function duplicateOptions(value: unknown): { readonly id?: string; readonly title?: unknown } & FileSizeWarningOptions {
	const raw = allowedRecord(value, DUPLICATE_FIELDS, 'Soundscaper desktop  duplicate options');
	if (raw.id !== undefined && (typeof raw.id !== 'string' || !raw.id)) {
		throw new TypeError('The Soundscaper desktop  duplicate project id is invalid.');
	}
	return Object.freeze({
		...(raw.id !== undefined && { id: raw.id }),
		...(raw.title !== undefined && { title: raw.title }),
		confirmFileSizeWarning: raw.confirmFileSizeWarning as FileSizeWarningOptions['confirmFileSizeWarning'],
		signal: raw.signal as AbortSignal | undefined, assertCurrent: raw.assertCurrent as FileSizeWarningOptions['assertCurrent'],
	});
}

function allowedRecord<const Field extends string>(value: unknown, fields: readonly Field[], name: string) {
	if (!isNonArrayObject(value)
		|| Object.getPrototypeOf(value) !== Object.prototype) throw new TypeError(`${name} must be a plain object.`);
	const keys = Reflect.ownKeys(value);
	if (keys.some((key) => typeof key !== 'string' || !fields.includes(key as Field))) {
		throw new TypeError(`${name} has unsupported fields.`);
	}
	const result: Partial<Record<Field, unknown>> = {};
	for (const field of fields) {
		if (Object.hasOwn(value, field)) result[field] = ownData(value, field, name);
	}
	return result as Record<Field, unknown>;
}

function exactRecord<const Field extends string>(value: unknown, fields: readonly Field[], name: string) {
	const result = allowedRecord(value, fields, name);
	if (Reflect.ownKeys(value as object).length !== fields.length || fields.some((field) => !Object.hasOwn(value as object, field))) {
		throw new TypeError(`${name} has missing fields.`);
	}
	return result;
}

function ownData(value: object, field: string, name: string): unknown {
	const descriptor = ownEnumerableDataDescriptor(value, field);
	if (!descriptor) {
		throw new TypeError(`${name}.${field} must be an own data property.`);
	}
	return descriptor.value;
}

function inheritedData(value: object, field: string): unknown {
	let candidate: object | null = value;
	while (candidate) {
		const descriptor = Object.getOwnPropertyDescriptor(candidate, field);
		if (descriptor) return Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
		candidate = Object.getPrototypeOf(candidate) as object | null;
	}
	return undefined;
}
