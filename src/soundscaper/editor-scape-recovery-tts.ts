/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	ASSISTANCE_ASSET_REFERENCE_LIMITS_V1, createAssistanceAssetReferenceV1, type AssistanceTtsScriptAssetReferenceV1,
} from '../common/editor/assistance/assistance-asset-reference-v1.ts';
import {
	ASSISTANCE_TTS_SCRIPT_SCAPE_KIND_V1, createAssistanceTtsScriptScapeProjectAssetExtensionV1,
} from '../common/editor/assistance/tts-script-scape-asset-extension-v1.ts';
import { exactRecordIdIndex } from '../common/editor/exact-record-id-index.ts';
import type { ScapeAssetDescriptor } from '../common/scape/archive-envelope.ts';
import type { SoundscaperProjectRepair } from './editor-project-recovery-repair.ts';
import type { SoundscaperProjectRecoveryChange } from './editor-project-recovery-types.ts';
import { validateSoundscaperProject, type SoundscaperProject } from './editor-project-validation.ts';

type DataRecord = Readonly<Record<string, unknown>>;
interface ScriptCandidate {
	readonly source: DataRecord;
	readonly reference: Readonly<AssistanceTtsScriptAssetReferenceV1>;
}

/** Prove the saved script independently before using it as evidence of an absent source identity. */
export function createTtsSourceDigestRecovery(original: DataRecord) {
	if (!Array.isArray(original.assistanceAssets) || original.assistanceAssets.length > ASSISTANCE_ASSET_REFERENCE_LIMITS_V1.maximumAssets
		|| !Array.isArray(original.sources)) return null;
	const sources: readonly unknown[] = original.sources;
	const assets = records(original.assistanceAssets);
	const scripts = assets.filter(asset => asset.kind === 'tts-script-v1');
	if (!scripts.length) return null;
	const scriptSourceIds = new Set(scripts.map(script => script.sourceId));
	const scriptSources: DataRecord[] = [];
	for (const value of sources) {
		const source = record(value);
		if (source && scriptSourceIds.has(source.id)) scriptSources.push(source);
	}
	const sourcesById = exactRecordIdIndex(scriptSources);
	const assetsById = exactRecordIdIndex(assets);
	const scriptsBySource = exactRecordIdIndex(scripts.map(asset => ({ id: asset.sourceId, asset })));
	const scriptsByBody = exactRecordIdIndex(scripts.map(asset => ({ id: record(asset.body)?.storageKey, asset })));
	const candidatesByBody = new Map<string, ScriptCandidate>();
	for (const script of scripts) {
		const source = sourcesById.get(script.sourceId);
		if (source?.kind !== 'audio' || Object.hasOwn(source, 'contentSha256') || assetsById.get(script.id) !== script
			|| scriptsBySource.get(script.sourceId)?.asset !== script
			|| scriptsByBody.get(record(script.body)?.storageKey)?.asset !== script) continue;
		try {
			const reference = createAssistanceAssetReferenceV1(script);
			if (reference.kind === 'tts-script-v1') candidatesByBody.set(reference.body.storageKey, { source, reference });
		} catch { /* An incomplete reference cannot corroborate the source identity. */ }
	}
	if (!candidatesByBody.size) return null;
	const extension = createAssistanceTtsScriptScapeProjectAssetExtensionV1();
	const verifiedScripts = new Map<string, string>();
	return {
		requiresBody(asset: ScapeAssetDescriptor): boolean {
			return asset.kind === ASSISTANCE_TTS_SCRIPT_SCAPE_KIND_V1
				&& candidatesByBody.get(asset.sourceId)?.reference.body.byteLength === asset.size;
		},
		async authenticateBody(asset: ScapeAssetDescriptor, bytes: Uint8Array<ArrayBuffer>, signal?: AbortSignal): Promise<void> {
			const candidate = candidatesByBody.get(asset.sourceId);
			if (!candidate) return;
			const { source, reference } = candidate;
			try {
				const [planned] = await extension.planExportAssets({
					project: { sources: [{ ...source, contentSha256: reference.sourceSha256 }], assistanceAssets: [reference] },
					store: { getMediaAssetMetadata: id => id === asset.sourceId ? asset : null }, signal,
				});
				if (planned?.entry !== asset.entry) return;
				await extension.validateExportAssetBody(planned, new Blob([bytes]), signal);
				signal?.throwIfAborted();
				verifiedScripts.set(reference.sourceId, reference.sourceSha256);
			} catch { signal?.throwIfAborted(); }
		},
		prepare(available: ReadonlySet<string>, verifiedAudioDigest: (id: string) => string | null) {
			if (!verifiedScripts.size) return null;
			const restorations = new Map<string, Readonly<{ digest: string; change: SoundscaperProjectRecoveryChange }>>();
			const recoveredSources = sources.map((value, index) => {
				const source = record(value);
				if (typeof source?.id !== 'string' || !available.has(source.id)) return value;
				const digest = verifiedScripts.get(source.id);
				if (!digest || digest !== verifiedAudioDigest(source.id)) return value;
				const change = Object.freeze({ path: `sources[${String(index)}].contentSha256`, reasonCode: 'data-reset' as const,
					reason: 'Restored the missing audio fingerprint from the verified PCM and its saved speech script.' });
				restorations.set(source.id, { digest, change });
				return { ...source, contentSha256: digest };
			});
			if (!restorations.size) return null;
			const project = { ...original, sources: recoveredSources };
			return {
				project,
				admit(): SoundscaperProjectRepair | null {
					if (!recoveredSources.every(value => {
						const source = record(value);
						return typeof source?.id === 'string' && available.has(source.id);
					})) return null;
					try { return validateSoundscaperProject(project) ? { project, changes: [] } : null; }
					catch { return null; }
				},
				retainedChanges(recovered: SoundscaperProject): readonly SoundscaperProjectRecoveryChange[] {
					return recovered.sources.flatMap(source => {
						const restoration = restorations.get(source.id);
						return restoration && source.contentSha256 === restoration.digest ? [restoration.change] : [];
					});
				},
			};
		},
	};
}

function record(value: unknown): DataRecord | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as DataRecord : null;
}

function records(values: readonly unknown[]): DataRecord[] {
	return values.map(record).filter(row => row !== null);
}
