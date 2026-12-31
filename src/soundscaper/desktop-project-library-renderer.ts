/* SPDX-License-Identifier: AGPL-3.0-only */

import type { TemporaryProjectPruneResult } from '../common/editor/controller/document/project-file-saving-composition.ts'
import { confirmFileSizeWarning, type FileSizeWarningConfirmation, type FileSizeWarningOptions } from '../common/editor/controller/shared/file-size-warning.ts'
import { admitSoundscaperDesktopPublication, rendererPublicationRequest, snapshotSoundscaperDesktopExpectedProject, soundscaperDesktopMediaWarningOptions, soundscaperDesktopPublicationWarningOptions, type SoundscaperDesktopRendererPublication as RendererPublication } from './desktop-project-library-publication-warning.ts'
import { SoundscaperDesktopFreezeSizeAdmission, assertSoundscaperDesktopMediaPublicationCurrent } from './desktop-project-library-freeze-size-warning.ts'
import { raceAbortablePromise } from '../common/foundation/abort-race.ts'
import { SCAPE_ARCHIVE_LIMITS } from '../common/scape/archive-limits.ts';
import { scapeAbortReason, throwIfScapeAborted } from '../common/scape/abort.ts'
import type { EditorProjectRuntimeProfile } from '../common/editor/project-runtime-profile.ts'
import {
	assertSoundscaperProjectProfile,
	soundscaperProjectClone,
} from './editor-project-profile.ts'
import { soundscaperProjectStoreAuthority } from './editor-project-store.ts'
import type { SoundscaperProject } from './editor-project-validation.ts'
import {
	soundscaperDesktopFreezeBodiesFromSnapshot,
	resolveSoundscaperDesktopRendererBridge,
	validateSoundscaperDesktopAbort,
	validateSoundscaperDesktopAcknowledgement,
	validateSoundscaperDesktopBundle,
	validateSoundscaperDesktopCatalogSnapshot,
	validateSoundscaperDesktopProjectId,
	validateSoundscaperDesktopRendererHandshake,
	type SoundscaperDesktopBody,
	type SoundscaperDesktopBundleSnapshot,
	type SoundscaperDesktopCatalogSnapshot,
	type SoundscaperDesktopProjectSummary,
	type SoundscaperDesktopRendererBridge,
} from './desktop-project-library-renderer-contract.ts'
import {
	acquireSoundscaperDesktopFreezeBodies,
	prepareSoundscaperDesktopFreezeUpload,
	type SoundscaperDesktopFreezeStore,
} from './desktop-project-library-freeze-media.ts'
import {
	SoundscaperDesktopProjectLibraryCommittedError,
	SoundscaperDesktopProjectLibraryIndeterminateError,
	SoundscaperDesktopRendererCatalog,
	type SoundscaperDesktopDuplicateAdmission,
	type SoundscaperDesktopRawShadowProjectStore,
} from './desktop-project-library-renderer-catalog.ts'
import {
	assertSoundscaperDesktopLocalPublicationCas,
	assertSoundscaperDesktopPublicationResult,
	assertSoundscaperDesktopWitnessRevision,
	createSoundscaperDesktopPublicationId,
	SoundscaperDesktopWitnessLedger,
	sameSoundscaperDesktopProject,
	soundscaperDesktopShadowMode, soundscaperDesktopShadowProject,
	type SoundscaperDesktopDuplicateOptions, type SoundscaperDesktopWitness,
} from './desktop-project-library-renderer-lifecycle.ts'
import {
	SoundscaperDesktopDeleteIntents,
	reconcileSoundscaperDesktopDeleteIntents,
	type SoundscaperDesktopDeleteIntentStore,
} from './desktop-project-library-delete-intents.ts'
import {
	allowedRecord, assertSoundscaperDesktopShadowStore, isSoundscaperDesktopCreateRefusal,
	isSoundscaperDesktopWriteFenceRefusal, readOptions, validateSoundscaperDesktopAdmission, type SoundscaperDesktopReadOptions,
} from './desktop-project-library-renderer-validation.ts'
import {
	validateSoundscaperNativePluginStateBodyIdV1,
	validateSoundscaperNativePluginStateBytesV1,
	validateSoundscaperPersistedNativePluginStateBodyV1,
	type SoundscaperDesktopNativePluginStateBodyDescriptorV1,
	type SoundscaperDesktopNativePluginStateBodyRecordV1,
} from './desktop-native-plugin-state-transport-v1.ts'
export interface SoundscaperDesktopProjectLibraryRendererComposition {
	readonly store: SoundscaperDesktopProjectLibraryShadowStore
}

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

export interface SoundscaperDesktopProjectLibraryRenderer {
	setFileSizeWarningConfirmation(confirmation?: FileSizeWarningConfirmation): void
	listProjects(options?: SoundscaperDesktopReadOptions): Promise<readonly Readonly<SoundscaperDesktopProjectSummary>[]>
	claimProjectWriteFence(projectId: string): Promise<string>
	readProject(projectId: string, options?: SoundscaperDesktopReadOptions): Promise<SoundscaperProject | null>
	createScapeProjectIfAbsent(project: unknown, options?: FileSizeWarningOptions): Promise<SoundscaperProject | null>
	publishFreshProjectIfAbsent(request: unknown): Promise<SoundscaperProject | null>
	publishProject(request: Readonly<{ readonly project: unknown; readonly signal?: AbortSignal }> & FileSizeWarningOptions | unknown):
		Promise<SoundscaperProject>
	publishProjectIfCurrent(expected: unknown, project: unknown, options?: FileSizeWarningOptions): Promise<SoundscaperProject | null>
	publishProjectIfCurrentWithWriteFence(
		expected: unknown, project: unknown, token: string, options?: FileSizeWarningOptions,
	): Promise<SoundscaperProject | null>
	deleteProject(projectId: string): Promise<void>
	deleteProjectIfCurrent(project: unknown): Promise<boolean>
	observePruneCatalog(): Promise<Readonly<SoundscaperDesktopCatalogSnapshot>>
	deleteAtCatalogRevision(projectId: string, metadataRevision: number, canDelete: () => boolean): Promise<TemporaryProjectPruneResult>
	cleanupDeletedProject(projectId: string): Promise<boolean>
	settleDeletedProject(projectId: string): Promise<boolean>
	duplicateProject(
		sourceProjectId: string,
		options: Readonly<SoundscaperDesktopDuplicateOptions>,
		admission: SoundscaperDesktopDuplicateAdmission,
	): Promise<SoundscaperProject>
	persistNativePluginState(bytes: Uint8Array): Promise<Readonly<SoundscaperDesktopNativePluginStateBodyDescriptorV1>>
	readNativePluginState(bodyId: string): Promise<Readonly<SoundscaperDesktopNativePluginStateBodyRecordV1> | null>
	readNativePluginStateMetadata(bodyId: string): Promise<Readonly<SoundscaperDesktopNativePluginStateBodyDescriptorV1> | null>
}

const RENDERER_COMPOSITIONS = new WeakMap<object, Readonly<{
	readonly profile: EditorProjectRuntimeProfile
	readonly store: SoundscaperDesktopProjectLibraryShadowStore
}>>()

export {
	SoundscaperDesktopProjectLibraryCommittedError,
	SoundscaperDesktopProjectLibraryIndeterminateError,
} from './desktop-project-library-renderer-catalog.ts'


/** Connect the packaged  bridge only to one authenticated durable V21 shadow. */
export async function connectSoundscaperDesktopProjectLibraryRenderer(
	profileValue: EditorProjectRuntimeProfile | unknown,
	compositionValue: SoundscaperDesktopProjectLibraryRendererComposition | unknown,
): Promise<SoundscaperDesktopProjectLibraryRenderer | null> {
	assertSoundscaperProjectProfile(profileValue)
	const profile = profileValue
	const composition = allowedRecord(
		compositionValue, ['store'], [], 'Soundscaper desktop  renderer composition',
	)
	const store = composition.store as SoundscaperDesktopProjectLibraryShadowStore
	soundscaperProjectStoreAuthority(profile, store)
	assertSoundscaperDesktopShadowStore(store)
	const bridge = resolveSoundscaperDesktopRendererBridge()
	if (!bridge) return null
	const status = store.getStatus() as Readonly<Record<string, unknown>>
	if (!status || status.state !== 'indexeddb' || status.persistent !== true) {
		throw new Error('The desktop  lifecycle requires a durable IndexedDB V21 shadow.')
	}
	const handshake = await bridge.connect()
	validateSoundscaperDesktopRendererHandshake(handshake, profile)
	if (bridge.handshakeState() !== 'admitted') {
		throw new TypeError('The Soundscaper desktop  bridge did not retain its admitted handshake.')
	}
	const intents = new SoundscaperDesktopDeleteIntents(store.settingsRepository)
	await reconcileSoundscaperDesktopDeleteIntents({ profile, bridge, shadow: store, intents })
	const renderer = Object.freeze(new Renderer(profile, store, bridge, intents))
	RENDERER_COMPOSITIONS.set(renderer, Object.freeze({ profile, store }))
	return renderer
}

/** Authenticate the renderer/store pair without exposing its bridge or CAS witnesses. */
export function assertSoundscaperDesktopProjectLibraryRendererComposition(
	profileValue: EditorProjectRuntimeProfile | unknown,
	store: unknown,
	renderer: unknown,
): asserts renderer is SoundscaperDesktopProjectLibraryRenderer {
	assertSoundscaperProjectProfile(profileValue)
	const composition = RENDERER_COMPOSITIONS.get(renderer as object)
	if (!composition || composition.profile !== profileValue || composition.store !== store) {
		throw new TypeError('The exact admitted Soundscaper desktop  renderer composition is required.')
	}
}

class Renderer implements SoundscaperDesktopProjectLibraryRenderer {
	readonly #profile: EditorProjectRuntimeProfile
	readonly #store: SoundscaperDesktopProjectLibraryShadowStore
	readonly #bridge: SoundscaperDesktopRendererBridge
	readonly #ledger: SoundscaperDesktopWitnessLedger
	readonly #catalog: SoundscaperDesktopRendererCatalog
	readonly #mediaAdmission = new SoundscaperDesktopFreezeSizeAdmission()
	#tail = Promise.resolve()

	constructor(
		profile: EditorProjectRuntimeProfile,
		store: SoundscaperDesktopProjectLibraryShadowStore,
		bridge: SoundscaperDesktopRendererBridge,
		intents: SoundscaperDesktopDeleteIntents,
	) {
		this.#profile = profile
		this.#store = store
		this.#bridge = bridge
		this.#ledger = new SoundscaperDesktopWitnessLedger(profile)
		this.#catalog = new SoundscaperDesktopRendererCatalog({
			profile,
			store,
			bridge,
			ledger: this.#ledger,
			intents,
			reconcile: (snapshot, options) => this.#reconcile(snapshot, options?.signal ?? undefined,
				this.#mediaAdmission.options(snapshot.bundle.project.projectId, snapshot.bundle.project.id, options, true)),
		})
	}

	listProjects(optionsValue: SoundscaperDesktopReadOptions = {}): Promise<readonly Readonly<SoundscaperDesktopProjectSummary>[]> {
		const options = readOptions(optionsValue)
		return this.#exclusive(() => this.#catalog.listProjects(options))
	}
	setFileSizeWarningConfirmation(confirmation?: FileSizeWarningConfirmation) {
		this.#mediaAdmission.setConfirmation(confirmation)
	}
	claimProjectWriteFence(projectId: string) {
		return this.#exclusive(async () => {
			const token = await this.#bridge.claimProjectWriteFence(validateSoundscaperDesktopProjectId(projectId))
			if (typeof token !== 'string' || !/^[a-f0-9]{48}$/u.test(token)) throw new TypeError('Invalid desktop write fence')
			return token
		})
	}

	readProject(projectIdValue: string, optionsValue: SoundscaperDesktopReadOptions = {}) {
		const projectId = validateSoundscaperDesktopProjectId(projectIdValue)
		const options = readOptions(optionsValue)
		return this.#exclusive(() => this.#readProject(projectId, options))
	}

	createScapeProjectIfAbsent(projectValue: unknown, options: FileSizeWarningOptions = {}): Promise<SoundscaperProject | null> {
		const request = rendererPublicationRequest(this.#profile, { project: projectValue, ...soundscaperDesktopPublicationWarningOptions(options) }, this.#store)
		const projectId = validateSoundscaperDesktopProjectId(String(request.project.id))
		return this.#exclusive(async () => {
			if (await this.#readProject(projectId, { signal: request.signal, assertCurrent: request.assertCurrent }) !== null) return null
			return this.#publishFromWitness(request, 'scape')
		})
	}

	publishFreshProjectIfAbsent(requestValue: unknown): Promise<SoundscaperProject | null> {
		const request = rendererPublicationRequest(this.#profile, requestValue, this.#store)
		return this.#exclusive(() => this.#publishFromWitness(request, 'fresh'))
	}

	publishProject(requestValue: unknown) {
		const request = rendererPublicationRequest(this.#profile, requestValue, this.#store)
		return this.#exclusive(() => this.#publishFromWitness(request))
	}

	publishProjectIfCurrent(expectedValue: unknown, projectValue: unknown, options: FileSizeWarningOptions = {}): Promise<SoundscaperProject | null> {
		const expected = snapshotSoundscaperDesktopExpectedProject(this.#profile, this.#store, expectedValue, projectValue)
		const request = rendererPublicationRequest(this.#profile, { project: projectValue, ...soundscaperDesktopPublicationWarningOptions(options) }, this.#store)
		const projectId = validateSoundscaperDesktopProjectId(String(expected.id))
		if (String(request.project.id) !== projectId) {
			throw new Error('Soundscaper desktop conditional publication requires one project identity.')
		}
		return this.#exclusive(async () => {
			const current = await this.#readProject(projectId, { signal: request.signal, assertCurrent: request.assertCurrent })
			return current === null || !sameSoundscaperDesktopProject(current, expected) ? null : this.#publishFromWitness(request);
		})
	}
	publishProjectIfCurrentWithWriteFence(
		expectedValue: unknown, projectValue: unknown, token: string, options: FileSizeWarningOptions = {},
	): Promise<SoundscaperProject | null> {
		const expected = snapshotSoundscaperDesktopExpectedProject(this.#profile, this.#store, expectedValue, projectValue)
		const request = rendererPublicationRequest(this.#profile, { project: projectValue, ...soundscaperDesktopPublicationWarningOptions(options) }, this.#store)
		const projectId = validateSoundscaperDesktopProjectId(String(expected.id))
		if (String(request.project.id) !== projectId || typeof token !== 'string'
			|| !/^[a-f0-9]{48}$/u.test(token)) throw new TypeError('Invalid fenced desktop publication')
		return this.#exclusive(async () => {
			const current = await this.#readProject(projectId, { signal: request.signal, assertCurrent: request.assertCurrent })
			assertSoundscaperDesktopMediaPublicationCurrent(request)
			if (current === null || !sameSoundscaperDesktopProject(current, expected)) return null
			if (sameSoundscaperDesktopProject(current, request.project)) {
				const valid = await raceAbortablePromise(this.#bridge.checkProjectWriteFence({ projectId, writeFence: token, expectedDocument: expected }), request.signal)
				assertSoundscaperDesktopMediaPublicationCurrent(request)
				if (typeof valid !== 'boolean') throw new TypeError('Desktop write fence check changed type')
				return valid ? current : null
			}
			try { return await this.#publishFromWitness({ ...request, writeFence: token, expectedDocument: expected }) }
			catch (error) {
				if (isSoundscaperDesktopWriteFenceRefusal(error)) return null
				throw error
			}
		})
	}

	deleteProject(projectIdValue: string) {
		return this.#exclusive(() => this.#catalog.deleteProject(projectIdValue))
	}

	deleteProjectIfCurrent(projectValue: unknown): Promise<boolean> {
		const expected = soundscaperProjectClone(this.#profile, projectValue)
		const projectId = validateSoundscaperDesktopProjectId(String(expected.id))
		return this.#exclusive(async () => {
			const current = await this.#readProject(projectId)
			if (current === null || !sameSoundscaperDesktopProject(current, expected)) return false
			return this.#catalog.deleteProjectForRollback(projectId)
		})
	}

	observePruneCatalog() {
		return this.#exclusive(() => this.#catalog.observeCatalog())
	}

	deleteAtCatalogRevision(projectId: string, metadataRevision: number, canDelete: () => boolean) {
		return this.#exclusive(() => this.#catalog.deleteAtCatalogRevision(projectId, metadataRevision, canDelete))
	}

	cleanupDeletedProject(projectIdValue: string) {
		return this.#exclusive(() => this.#catalog.cleanupDeletedProject(projectIdValue))
	}

	settleDeletedProject(projectIdValue: string) {
		return this.#exclusive(() => this.#catalog.settleDeletedProject(projectIdValue))
	}

	duplicateProject(sourceProjectId: string, options: SoundscaperDesktopDuplicateOptions, admission: SoundscaperDesktopDuplicateAdmission) {
		return this.#exclusive(() => this.#catalog.duplicateProject(sourceProjectId, options, admission))
	}
	persistNativePluginState(bytesValue: Uint8Array) {
		const bytes = validateSoundscaperNativePluginStateBytesV1(bytesValue)
		return this.#exclusive(async () => validateSoundscaperPersistedNativePluginStateBodyV1(
			await this.#bridge.persistNativePluginState(bytes),
			bytes,
		))
	}

	readNativePluginState(bodyIdValue: string) {
		const bodyId = validateSoundscaperNativePluginStateBodyIdV1(bodyIdValue)
		return this.#exclusive(() => this.#bridge.readNativePluginState(bodyId))
	}
	readNativePluginStateMetadata(bodyId: string) {
		return this.#exclusive(() => this.#bridge.readNativePluginStateMetadata(bodyId))
	}

	#publishFromWitness(request: RendererPublication): Promise<SoundscaperProject>
	#publishFromWitness(request: RendererPublication, creation: 'fresh' | 'scape'): Promise<SoundscaperProject | null>
	async #publishFromWitness(request: RendererPublication, creation?: 'fresh' | 'scape'): Promise<SoundscaperProject | null> {
		const projectId = validateSoundscaperDesktopProjectId(String(request.project.id))
		assertSoundscaperDesktopMediaPublicationCurrent(request)
		const catalog = await this.#catalog.observeCatalog({ signal: request.signal })
		assertSoundscaperDesktopMediaPublicationCurrent(request)
		if (creation && catalog.projects.some(({ id }) => id === projectId)) return null
		const witness = this.#ledger.take(projectId)
		if (creation && witness.kind !== 'absent') throw new Error('Desktop create requires an absence witness.')
		if (witness.kind === 'current'
			&& sameSoundscaperDesktopProject(request.project, witness.project)) {
			return this.#catalog.confirmUnchangedSave(witness, request)
		}
		assertSoundscaperDesktopWitnessRevision(witness, request.project.revision, creation === 'scape')
		try {
			return await this.#publish(Object.freeze({
				...request,
				createOnly: creation !== undefined,
				allowImportedRevision: creation === 'scape',
				expectedMetadataRevision: witness.expectedMetadataRevision,
				expectedProject: witness.kind === 'absent' ? null : witness.expectedProject,
			}), witness)
		} catch (error) {
			this.#ledger.clear()
			if (creation && isSoundscaperDesktopCreateRefusal(error)) {
				assertSoundscaperDesktopMediaPublicationCurrent(request)
				const current = validateSoundscaperDesktopCatalogSnapshot(
					await raceAbortablePromise(this.#bridge.listProjects(), request.signal, scapeAbortReason),
				)
				assertSoundscaperDesktopMediaPublicationCurrent(request)
				if (current.projects.some(({ id }) => id === projectId)) return null
			}
			throw error
		}
	}

	async #readProject(projectId: string, options?: SoundscaperDesktopReadOptions) {
		const project = await this.#catalog.readProject(projectId, options)
		if (project === null) this.#mediaAdmission.forget(projectId)
		return project
	}

	async #publish(request: NormalizedPublication, witness: SoundscaperDesktopWitness) {
		await admitSoundscaperDesktopPublication(request)
		throwIfScapeAborted(request.signal)
		const projectId = validateSoundscaperDesktopProjectId(String(request.project.id))
		const bodies = soundscaperDesktopFreezeBodiesFromSnapshot(request.project, request.documentSha256)
		const mediaOptions = this.#mediaAdmission.options(projectId, witness.kind === 'current' ? witness.entryId : undefined, soundscaperDesktopMediaWarningOptions(request))
		const upload = prepareSoundscaperDesktopFreezeUpload(request.project, bodies)
		await confirmFileSizeWarning(upload.byteLength,
			SCAPE_ARCHIVE_LIMITS.maximumExpandedBytes, 'Desktop project media', mediaOptions)
		const currentValue = await this.#store.loadProject(projectId, request.signal ? { signal: request.signal } : {})
		const current = currentValue == null ? null : soundscaperProjectClone(this.#profile, currentValue)
		assertSoundscaperDesktopLocalPublicationCas(this.#profile, current, request, witness)
		assertSoundscaperDesktopMediaPublicationCurrent(mediaOptions)
		const publicationId = createSoundscaperDesktopPublicationId()
		let finishEntryId: string | null = null
		let committed = false
		try {
			const admission = validateSoundscaperDesktopAdmission(await raceAbortablePromise(this.#bridge.beginPublication({
				publicationId,
				expectedMetadataRevision: request.expectedMetadataRevision,
				expectedProject: request.expectedProject,
				project: request.project,
				bodies,
				...(!!request.writeFence && {
					writeFence: request.writeFence, expectedDocument: request.expectedDocument,
				}),
			}), request.signal), bodies.length)
			mediaOptions.assertCurrentEntry(admission.projectEntryId)
			if (admission.publicationId !== publicationId) {
				throw new Error('The desktop  publication admission changed its renderer operation id.')
			}
			for (const bodyIndex of admission.requiredBodyIndexes) {
				assertSoundscaperDesktopMediaPublicationCurrent(mediaOptions)
				await this.#uploadBody(publicationId, bodyIndex, bodies[bodyIndex], upload.stream, request.signal)
			}
			assertSoundscaperDesktopMediaPublicationCurrent(mediaOptions)
			finishEntryId = admission.projectEntryId
			const result = validateSoundscaperDesktopBundle(
				this.#profile,
				await this.#bridge.finishPublication({ publicationId }),
				projectId,
			)
			assertSoundscaperDesktopPublicationResult(request, result, finishEntryId)
			committed = true
			mediaOptions.rememberForEntry(result.bundle.project.id)
			const reconciled = await this.#reconcile(result, request.signal, mediaOptions)
			this.#ledger.commitSnapshot(request.expectedMetadataRevision, result)
			return reconciled
		} catch (error) {
			if (error instanceof SoundscaperDesktopProjectLibraryIndeterminateError) throw error
			if (committed) {
				throw new SoundscaperDesktopProjectLibraryCommittedError('publication', projectId, error)
			}
			let primary = error
			try { validateSoundscaperDesktopAbort(await this.#bridge.abortPublication({ publicationId })) }
			catch (cleanupError) {
				primary = new AggregateError(
					[error, cleanupError],
					'Soundscaper desktop  publication and abort both failed.',
					{ cause: error },
				)
			}
			// Main can commit this upload only after the renderer requests Finish.
			if (finishEntryId === null || isSoundscaperDesktopWriteFenceRefusal(primary)
				|| (request.createOnly && isSoundscaperDesktopCreateRefusal(error))) throw primary
			const recovered = await this.#catalog.recoverPublication(request, finishEntryId, primary)
			if (recovered === null) throw primary
			try {
				mediaOptions.rememberForEntry(recovered.bundle.project.id)
				const reconciled = await this.#reconcile(recovered, request.signal, mediaOptions)
				this.#ledger.commitSnapshot(request.expectedMetadataRevision, recovered)
				return reconciled
			} catch (reconcileError) {
				throw new SoundscaperDesktopProjectLibraryCommittedError(
					'publication', projectId, reconcileError,
				)
			}
		}
	}

	async #uploadBody(
		publicationId: string,
		bodyIndex: number,
		descriptor: Readonly<SoundscaperDesktopBody>,
		stream: ReturnType<typeof prepareSoundscaperDesktopFreezeUpload>['stream'],
		signal?: AbortSignal,
	) {
		await stream(
			descriptor,
			this.#store,
			async (offset, bytes, final) => {
				const acknowledgement = await this.#bridge.writePublicationChunk({
					publicationId, bodyIndex, offset, bytes,
				})
				validateSoundscaperDesktopAcknowledgement(
					acknowledgement, bodyIndex, offset + bytes.byteLength, final,
				)
			},
			signal,
		)
	}

	async #reconcile(
		snapshot: Readonly<SoundscaperDesktopBundleSnapshot>,
		signal: AbortSignal | undefined,
		mediaOptions: FileSizeWarningOptions,
	) {
		throwIfScapeAborted(signal)
		const currentValue = await this.#store.loadProject(
			snapshot.bundle.project.projectId, signal ? { signal } : {},
		)
		const current = currentValue == null ? null : soundscaperProjectClone(this.#profile, currentValue)
		const shadow = soundscaperDesktopShadowProject(snapshot.project)
		const mode = soundscaperDesktopShadowMode(current, shadow)
		const acquisition = await acquireSoundscaperDesktopFreezeBodies(
			snapshot, this.#bridge, this.#store, signal, mediaOptions,
		)
		try {
			assertSoundscaperDesktopMediaPublicationCurrent(mediaOptions)
			const retainsShadow = mode === 'same' && acquisition.acquiredBodyCount === 0
			let result: unknown = current
			if (mode === 'same') {
				if (!retainsShadow) result = await this.#store.projectRepository.saveIfCurrent(current!, current!)
			} else if (mode === 'create') {
				result = await this.#store.projectRepository.createForScapeImportIfAbsent(shadow)
			} else {
				result = await this.#store.projectRepository.saveIfCurrent(current!, shadow)
			}
			if (result == null) throw new Error('The renderer shadow changed before desktop reconciliation.')
			if (!retainsShadow && !sameSoundscaperDesktopProject(soundscaperProjectClone(this.#profile, result), shadow)) {
				throw new Error('The renderer shadow changed its desktop project document.')
			}
			acquisition.commit()
			return snapshot.project
		} catch (error) {
			try { await acquisition.rollback() }
			catch (cleanupError) {
				throw new AggregateError(
					[error, cleanupError],
					'Soundscaper desktop shadow reconciliation and freeze cleanup failed.',
				)
			}
			throw error
		}
	}

	#exclusive<Result>(operation: () => Promise<Result>) {
		const admitted = this.#tail.then(operation, operation)
		this.#tail = admitted.then(() => undefined, () => undefined)
		return admitted
	}
}

interface NormalizedPublication extends RendererPublication {
	readonly createOnly: boolean
	readonly allowImportedRevision: boolean
	readonly expectedMetadataRevision: number
	readonly expectedProject: Readonly<{ readonly projectRevision: number; readonly projectSha256: string }> | null
}
