/* SPDX-License-Identifier: AGPL-3.0-only */

import { deferredArchiveRuntime } from '../common/editor/controller/document/deferred-archive-runtime.ts';
import { withProjectOpenRecovery } from '../common/editor/controller/document/project-open-recovery.ts';
import { EXTERNAL_MEDIA_ENCODING } from '../common/editor/desktop-external-media.ts';
import type { ProjectRecoveryChange } from '../common/editor/project-recovery-reason.ts';
import type { SoundscaperScapeRecoveryOptions } from './editor-scape-recovery.ts';
import {
	PROJECT_SCHEMA_VERSION,
	SOUNDSCAPER_PROJECT_SCHEMA_FAMILY,
} from '../common/editor/project-schema-identity.ts';
import type { ScapeProjectInput } from '../common/editor/scape-project-input.ts';
import type { ScapeProjectAssetExtension } from '../common/editor/scape-project-asset-extension.ts';
import type { ScapeManifest } from '../common/editor/scape-archive-envelope.ts';
import { ScapeProjectReopenConflictError } from '../common/editor/scape-project-canonical-inspection.ts';
import { awaitScapeReadOperation } from '../common/scape/abort.ts';
import {
	adaptSoundscaperScapeNativePluginStateStore,
	SOUNDSCAPER_SCAPE_NATIVE_PLUGIN_STATE_KIND,
	soundscaperScapeNativeBodyIds,
	type SoundscaperScapeNativePluginStateStore,
} from './editor-native-plugin-state-scape.ts';
import { createSoundscaperProjectFeatureCompatibilityService } from
	'./editor-project-feature-compatibility.ts';
import { rebindSoundscaperProjectSourceIdentities } from './editor-project-feature-requirements.ts';
import {
	admitOwnedSoundscaperProjectDocument,
	admitSoundscaperScapeInspectionDocument,
	cloneSoundscaperProject,
	loadSoundscaperProject,
	type SoundscaperProject,
} from './editor-project.ts';
import { createSoundscaperScapeProjectAssetExtension } from './editor-scape-assets.ts';
import { MAXIMUM_DESKTOP_PROJECT_TITLE_BYTES, soundscaperProjectTitleWithSuffix } from './editor-project-copy-title.ts';

export interface SoundscaperScapeNativeStore extends SoundscaperScapeNativePluginStateStore {
	readonly maximumProjectTitleBytes?: typeof MAXIMUM_DESKTOP_PROJECT_TITLE_BYTES;
	loadProject?(projectId: string, options?: Readonly<{ signal?: AbortSignal }>): PromiseLike<unknown> | unknown;
}

/** Bind portable archive I/O to the family-qualified Soundscaper baseline. */
export function createSoundscaperScapeNativeRuntime() {
	const { copyFutureScapeArchive, exportScapeProject, importScapeProject, inspectScapeProject } =
		deferredArchiveRuntime;
	const compatibility = createSoundscaperProjectFeatureCompatibilityService();
	const projectAssetExtension = createSoundscaperScapeProjectAssetExtension();
	const desktopImportAssetExtension = Object.freeze<ScapeProjectAssetExtension>({
		...projectAssetExtension,
		stageImportAssets(request) {
			const { archiveProject, project } = request;
			const originalTitle = archiveProject.title;
			const copyTitle = project.title;
			// The shared importer has reserved a collision copy by this point.
			if (project.id !== archiveProject.id && typeof originalTitle === 'string'
				&& typeof copyTitle === 'string' && copyTitle.startsWith(originalTitle)) {
				project.title = soundscaperProjectTitleWithSuffix(originalTitle, copyTitle.slice(originalTitle.length));
			}
			return projectAssetExtension.stageImportAssets(request);
		},
	});
	async function openWithRecovery<Result extends object>(input: ScapeProjectInput,
		options: Readonly<Record<string, unknown>> & SoundscaperScapeRecoveryOptions,
		open: (input: ScapeProjectInput, options: Readonly<Record<string, unknown>>) => Promise<Result>,
	): Promise<Result & { readonly recoveryChanges?: readonly ProjectRecoveryChange[] }> {
		const recover = async () => {
			const { recoverSoundscaperScape } = await import('./editor-scape-recovery.ts');
			return recoverSoundscaperScape(input, { ...options, projectAssetExtension },
				(file, overrides) => open(file, { ...options, ...overrides }));
		};
		if (options.recover === true) {
			const recovered = await recover();
			if (recovered) return recovered;
		}
		return withProjectOpenRecovery(() => open(input, options), async () => {
			if (options.recover !== undefined) return null;
			const recovered = await recover();
			return recovered ? { value: recovered } : null;
		});
	}
	return Object.freeze({
		inspectScapeProject: (
			input: ScapeProjectInput,
			store: SoundscaperScapeNativeStore | null = null,
			options: Readonly<Record<string, unknown>> & Readonly<{ signal: AbortSignal }>,
			retention: Readonly<{ retain(settlement: PromiseLike<unknown>): void }>,
		) => openWithRecovery(input, options, (file, currentOptions) => inspectScapeProject(file, store, {
			...currentOptions,
			loadProject: admitSoundscaperScapeInspectionDocument,
			currentProjectSchemaFamily: SOUNDSCAPER_PROJECT_SCHEMA_FAMILY,
			currentProjectSchemaVersion: PROJECT_SCHEMA_VERSION,
			projectFeatureCompatibility: compatibility,
			projectAssetExtension,
		}, retention)),
		importScapeProject: async (
			input: ScapeProjectInput,
			store: SoundscaperScapeNativeStore,
			options: Readonly<Record<string, unknown>> & SoundscaperScapeRecoveryOptions = {},
		) => {
			const adaptedStore = adaptSoundscaperScapeNativePluginStateStore(store);
			const importAssetExtension = store.maximumProjectTitleBytes === MAXIMUM_DESKTOP_PROJECT_TITLE_BYTES
				? desktopImportAssetExtension : projectAssetExtension;
			const result = await openWithRecovery(input, options, (file, currentOptions) => importScapeProject(file, adaptedStore, {
				...currentOptions,
				// These read modes only admit the decoder's private document.
				loadProject: currentOptions.readDocumentOnly === true || currentOptions.stageForRead === true
					? admitSoundscaperScapeInspectionDocument : loadSoundscaperProject,
				currentProjectSchemaFamily: SOUNDSCAPER_PROJECT_SCHEMA_FAMILY,
				currentProjectSchemaVersion: PROJECT_SCHEMA_VERSION,
				rebindProjectSourceIdentities: rebindSoundscaperProjectSourceIdentities,
				projectAssetExtension: importAssetExtension,
			}));
			if (result.readOnly) return result;
			if (result.collision === 'reuse') await verifyReusedNativePluginState(result.project, result.manifest, store, options);
			// Document-only reads and managed-media staging keep the decoded document private.
			// External and extension writers can receive nested source or body descriptors.
			const ownsDocument = result.collision === null && result.publicationCommitted !== true
				&& (!result.closeStagedRead || result.manifest.assets.every(({ kind, encoding }: ScapeManifest['assets'][number]) => (
					encoding !== EXTERNAL_MEDIA_ENCODING && (kind === 'audio' || kind === 'video' || kind === 'video-timing')
				)));
			try {
				const project = ownsDocument ? admitOwnedSoundscaperProjectDocument(result.project) : cloneSoundscaperProject(result.project);
				return Object.freeze({ ...result, project });
			}
			catch (error) {
				await result.closeStagedRead?.();
				throw error;
			}
		},
		exportScapeProject: (
			project: SoundscaperProject | unknown,
			store: SoundscaperScapeNativeStore,
			options: Readonly<Record<string, unknown>> = {},
		) => exportScapeProject(
			cloneSoundscaperProject(project),
			adaptSoundscaperScapeNativePluginStateStore(store),
			{
				...options,
				currentProjectSchemaFamily: SOUNDSCAPER_PROJECT_SCHEMA_FAMILY,
				currentProjectSchemaVersion: PROJECT_SCHEMA_VERSION,
				projectAssetExtension,
			},
		),
		copyScapeArchive: (
			input: ScapeProjectInput,
			write: (bytes: Uint8Array) => void | PromiseLike<void>,
			options: Readonly<Record<string, unknown>> = {},
		) => copyFutureScapeArchive(input, write, {
			...options,
			currentProjectSchemaFamily: SOUNDSCAPER_PROJECT_SCHEMA_FAMILY,
			projectAssetExtension,
		}),
	});
}

/** A matching working document still needs every opaque body owned by the verified archive. */
async function verifyReusedNativePluginState(project: SoundscaperProject, manifest: ScapeManifest, store: SoundscaperScapeNativeStore,
	{ signal, assertCurrent }: SoundscaperScapeRecoveryOptions): Promise<void> {
	let bodyIdFor: ReturnType<typeof soundscaperScapeNativeBodyIds> | undefined;
	for (const asset of manifest.assets) {
		if (asset.kind !== SOUNDSCAPER_SCAPE_NATIVE_PLUGIN_STATE_KIND) continue;
		assertCurrent?.();
		const bodyId = (bodyIdFor ??= soundscaperScapeNativeBodyIds(project))(asset);
		if (!bodyId) throw new ScapeProjectReopenConflictError();
		const receipt = await awaitScapeReadOperation(() => store.getNativePluginStateBodyMetadata?.(bodyId), signal);
		assertCurrent?.();
		if (!receipt || receipt.byteLength !== asset.size || receipt.sha256 !== asset.sha256) throw new ScapeProjectReopenConflictError();
	}
}
