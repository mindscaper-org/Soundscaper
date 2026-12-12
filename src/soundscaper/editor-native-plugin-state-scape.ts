/* SPDX-License-Identifier: AGPL-3.0-only */

import type { ScapeAssetDescriptor } from '../common/scape/archive-envelope.ts';
import { readSessionSnapshots } from '../common/editor/session-snapshots.ts';
import { normalizeSoundscaperNativePluginStates, type SoundscaperNativePluginStateBody } from './editor-native-plugin-state.ts';
import type { ScapeManifest } from '../common/editor/scape-archive-envelope.ts';
import { canonicalMediaContentBlob, digestMediaContent } from '../common/media/content-digest.ts';
import { verifyScapeExtractedAsset } from '../common/scape/asset-bytes.ts';
import { extractScapeVideo, SCAPE_VIDEO_MAXIMUM_CHUNK_BYTES } from '../common/editor/scape-archive-video.ts'
import { awaitScapeReadOperation, throwIfScapeAborted } from '../common/scape/abort.ts'
import type {
	ScapeProjectAssetExtension,
	ScapeProjectAssetExtensionExportRequest,
	ScapeProjectAssetExtensionImportRequest,
} from '../common/editor/scape-project-asset-extension.ts'
import type { PlannedScapeExportAsset } from '../common/editor/scape-export-plan.ts'
import { validateSoundscaperProject, type SoundscaperProject } from './editor-project-validation.ts'

export const SOUNDSCAPER_SCAPE_NATIVE_PLUGIN_STATE_KIND = 'native-plugin-state'
export const SOUNDSCAPER_SCAPE_NATIVE_PLUGIN_STATE_ENCODING = 'opaque-bytes-v1'
export const SOUNDSCAPER_SCAPE_NATIVE_PLUGIN_STATE_MIME =
	'application/vnd.soundscaper.native-plugin-state'

export interface SoundscaperScapeNativePluginStateStore {
	getNativePluginStateBodyMetadata?(bodyId: string): PromiseLike<Readonly<{
		byteLength: number
		sha256: string
	}> | null> | Readonly<{ byteLength: number; sha256: string }> | null
	loadNativePluginStateBody?(
		bodyId: string,
		options?: Readonly<{ signal?: AbortSignal }>,
	): PromiseLike<Blob | Uint8Array | null> | Blob | Uint8Array | null
	persistNativePluginStateBody?(
		bytes: Uint8Array,
		expected: Readonly<SoundscaperNativePluginStateBody>,
	): PromiseLike<Readonly<SoundscaperNativePluginStateBody>> |
		Readonly<SoundscaperNativePluginStateBody>
}

interface NativeStateValidation {
	readonly descriptors: readonly ScapeAssetDescriptor[]
}

const nativeExportBodyReads = new WeakMap<object, Map<string, string>>()

/** Portable opaque-state ownership for exact baseline `.scape` archives. */
export function createSoundscaperNativePluginStateScapeExtension():
	Readonly<ScapeProjectAssetExtension> {
	const extension: ScapeProjectAssetExtension = {
		assetKinds: Object.freeze([SOUNDSCAPER_SCAPE_NATIVE_PLUGIN_STATE_KIND]),
		// The shared extension contract requires one owned source kind. baseline stores
		// these references at the document root, so none is added to project.sources.
		sourceKinds: Object.freeze([SOUNDSCAPER_SCAPE_NATIVE_PLUGIN_STATE_KIND]),
		planExportAssets: async ({ project, store, signal }: ScapeProjectAssetExtensionExportRequest) => {
			throwIfScapeAborted(signal)
			const bodies = uniqueProjectBodies(project)
			const stateStore = store as SoundscaperScapeNativePluginStateStore
			if (bodies.length && typeof stateStore.getNativePluginStateBodyMetadata !== 'function') {
				throw new TypeError('Native plug-in state export requires body metadata authority.')
			}
			const reads = nativeExportBodyReads.get(store)
			const mediaKeys = reads && bodies.length
				? new Set((project as SoundscaperProject).sources.map(({ storageKey }) => storageKey)) : null
			const assets: PlannedScapeExportAsset[] = []
			let nextAlias = 0
			for (const body of bodies) {
				const metadata = await awaitScapeReadOperation(() => stateStore.getNativePluginStateBodyMetadata!(body.bodyId), signal)
				if (!metadata || metadata.byteLength !== body.byteLength || metadata.sha256 !== body.sha256) {
					throw new Error(`Native plug-in state ${body.bodyId} is unavailable or changed.`)
				}
				// The shared export loop reads by key. Give native bodies their own read keys when a media alias also claims one.
				let storageKey = body.bodyId
				while (mediaKeys?.has(storageKey)) {
					storageKey = `native-plugin-state:archive:${String(nextAlias)}`
					nextAlias += 1
				}
				reads?.set(storageKey, body.bodyId)
				assets.push(exportAsset(body, storageKey))
			}
			return Object.freeze(assets)
		},
		validateExportAssetBody: async (asset: PlannedScapeExportAsset, body: Blob, signal?: AbortSignal) => {
			throwIfScapeAborted(signal)
			const canonical = canonicalMediaContentBlob(body)
			if (canonical.size !== asset.size) {
				throw new Error('A native plug-in state export body changed size.')
			}
			const sha256 = await digestMediaContent(canonical, { signal })
			if (sha256 !== asset.expectedSha256) {
				throw new Error('A native plug-in state export body failed its SHA-256.')
			}
		},
		validateImportAssets: (project: unknown, manifest: ScapeManifest) => validateImportAssets(project, manifest),
		stageImportAssets: (request: ScapeProjectAssetExtensionImportRequest) => stageImportAssets(request),
		validateReboundProject: (project: unknown) => { validateSoundscaperProject(project) },
		sourceStorageRole: () => 'none',
	}
	return Object.freeze(extension)
}

/** Make root-owned state bodies readable through the common media export loop. */
export function adaptSoundscaperScapeNativePluginStateStore<Store extends object>(
	store: Store & SoundscaperScapeNativePluginStateStore,
): Store {
	if (!store || typeof store !== 'object') throw new TypeError('A `.scape` project store is required.')
	const reads = new Map<string, string>()
	const adapted = new Proxy(store, {
		get(target, property, receiver) {
			if (property === 'loadMediaAsset') {
				return async (storageKey: string, options?: Readonly<{ signal?: AbortSignal }>) => {
					const bodyId = reads.get(storageKey)
					if (bodyId !== undefined) {
						if (typeof target.loadNativePluginStateBody !== 'function') {
							throw new TypeError('Native plug-in state export requires body read authority.')
						}
						const body = await target.loadNativePluginStateBody(bodyId, options)
						if (body === null) return null
						return body instanceof Blob ? body : blobFromBytes(body)
					}
					const loader = Reflect.get(target, property, receiver) as
						((key: string, value?: unknown) => unknown) | undefined
					return typeof loader === 'function' ? Reflect.apply(loader, target, [storageKey, options]) : null
				}
			}
			const value = Reflect.get(target, property, receiver)
			return typeof value === 'function' ? value.bind(target) : value
		},
	})
	nativeExportBodyReads.set(adapted, reads)
	return adapted
}

function exportAsset(body: Readonly<SoundscaperNativePluginStateBody>, storageKey: string): PlannedScapeExportAsset {
	const source = Object.freeze({
		kind: SOUNDSCAPER_SCAPE_NATIVE_PLUGIN_STATE_KIND,
		id: body.bodyId,
		storageKey: body.bodyId,
		name: 'Native plug-in state',
		mimeType: SOUNDSCAPER_SCAPE_NATIVE_PLUGIN_STATE_MIME,
	})
	return Object.freeze({
		source,
		sourceId: body.bodyId,
		storageKey,
		kind: SOUNDSCAPER_SCAPE_NATIVE_PLUGIN_STATE_KIND,
		entry: `native-plugin-state/${body.sha256}.bin`,
		encoding: SOUNDSCAPER_SCAPE_NATIVE_PLUGIN_STATE_ENCODING,
		mimeType: SOUNDSCAPER_SCAPE_NATIVE_PLUGIN_STATE_MIME,
		size: body.byteLength,
		expectedSha256: body.sha256,
	})
}

function validateImportAssets(project: unknown, manifest: ScapeManifest): NativeStateValidation {
	const expected = new Map(uniqueProjectBodies(project).map((body) => [body.bodyId, body]))
	const descriptors = manifest.assets.filter(
		({ kind }) => kind === SOUNDSCAPER_SCAPE_NATIVE_PLUGIN_STATE_KIND,
	)
	if (descriptors.length !== expected.size) {
		throw new Error('The `.scape` archive native plug-in state inventory is incomplete or unreferenced.')
	}
	for (const descriptor of descriptors) {
		const body = expected.get(descriptor.sourceId)
		if (!body
			|| descriptor.entry !== `native-plugin-state/${body.sha256}.bin`
			|| descriptor.encoding !== SOUNDSCAPER_SCAPE_NATIVE_PLUGIN_STATE_ENCODING
			|| descriptor.mimeType !== SOUNDSCAPER_SCAPE_NATIVE_PLUGIN_STATE_MIME
			|| descriptor.size !== body.byteLength
			|| descriptor.sha256 !== body.sha256) {
			throw new Error('A `.scape` native plug-in state descriptor does not match its project reference.')
		}
	}
	return Object.freeze({ descriptors: Object.freeze(descriptors) })
}

async function stageImportAssets(request: Readonly<ScapeProjectAssetExtensionImportRequest>): Promise<void> {
	const validation = request.validation as NativeStateValidation
	if (!validation?.descriptors || !Array.isArray(validation.descriptors)) {
		throw new TypeError('Native plug-in state import validation is required.')
	}
	if (validation.descriptors.length === 0) return
	const store = request.store as typeof request.store & SoundscaperScapeNativePluginStateStore
	if (typeof store.persistNativePluginStateBody !== 'function') {
		throw new TypeError('Native plug-in state import requires body persistence authority.')
	}
	const bodies = new Map(uniqueProjectBodies(request.project).map((body) => [body.bodyId, body]))
	for (const descriptor of validation.descriptors) {
		throwIfScapeAborted(request.signal)
		const expected = bodies.get(descriptor.sourceId)
		const entry = request.entryByName.get(descriptor.entry)
		if (!expected || !entry) throw new Error('A native plug-in state archive entry is missing.')
		const bytes = new Uint8Array(expected.byteLength)
		let size = 0
		const extracted = await extractScapeVideo(entry, {
			maximumChunkBytes: SCAPE_VIDEO_MAXIMUM_CHUNK_BYTES,
			get bytesWritten() { return size },
			write: (chunk) => {
				if (chunk.byteLength > expected.byteLength - size) {
					throw new RangeError('Native plug-in state exceeded its admitted size.')
				}
				bytes.set(chunk, size)
				size += chunk.byteLength
				return Promise.resolve()
			},
			commit: () => Promise.resolve({}),
			abort: () => Promise.resolve(),
		}, request.signal, request.expandedByteBudget)
		throwIfScapeAborted(request.signal)
		verifyScapeExtractedAsset(descriptor, extracted.digest, extracted.size, expected.bodyId)
		const persisted = await store.persistNativePluginStateBody(bytes, expected)
		throwIfScapeAborted(request.signal)
		if (persisted.bodyId !== expected.bodyId || persisted.sha256 !== expected.sha256
			|| persisted.byteLength !== expected.byteLength) {
			throw new Error('The imported native plug-in state body changed during persistence.')
		}
	}
}

function uniqueProjectBodies(project: SoundscaperProject | unknown):
	readonly Readonly<SoundscaperNativePluginStateBody>[] {
	validateSoundscaperProject(project)
	const exactProject = project as SoundscaperProject
	const unique = new Map<string, Readonly<SoundscaperNativePluginStateBody>>()
	const statesBySnapshot = readSessionSnapshots(project).map(({ state }) => state.nativePluginStates)
	for (const states of [exactProject.nativePluginStates, ...statesBySnapshot]) {
		for (const { stateBody } of normalizeSoundscaperNativePluginStates(states)) {
			const previous = unique.get(stateBody.bodyId)
			if (previous && previous.byteLength !== stateBody.byteLength) {
				throw new Error(`Native plug-in state instances disagree on byte length for ${stateBody.bodyId}.`)
			}
			unique.set(stateBody.bodyId, stateBody)
		}
	}
	return Object.freeze([...unique.values()])
}

function blobFromBytes(value: unknown): Blob {
	if (!(value instanceof Uint8Array) || !(value.buffer instanceof ArrayBuffer)) {
		throw new TypeError('Native plug-in state storage returned non-ordinary bytes.')
	}
	return new Blob([new Uint8Array(value.buffer, value.byteOffset, value.byteLength)])
}
