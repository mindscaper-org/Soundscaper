/* SPDX-License-Identifier: AGPL-3.0-only */

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { normalizeAssistanceAssetReferencesV1, type AssistanceTranscriptAssetReferenceV1 } from './assistance-asset-reference-v1.ts';
import { createAssistanceTranscript, type TranscriptDraft } from './transcript.ts';
import type { TranscriptEditingBody } from '../transcript-editing.ts';

export const RENDERED_TRANSCRIPT_RECIPE = 'audio-render-transcript';

export interface LoadedTranscriptBody extends TranscriptEditingBody {
	readonly reference: AssistanceTranscriptAssetReferenceV1;
}

interface TranscriptSourceProject {
	readonly assistanceAssets?: unknown;
	readonly tracks: readonly Readonly<Record<string, unknown>>[];
	readonly sources: readonly Readonly<Record<string, unknown>>[];
}

export function visibleTranscriptReferences(project: TranscriptSourceProject, sourceIds?: ReadonlySet<unknown>) {
	const trackAssets = new Set<string>();
	for (const track of project.tracks) {
		if (track.type !== 'label') continue;
		const extensions = track.opaqueExtensions as Readonly<Record<string, unknown>> | undefined;
		const transcript = extensions?.['org.soundscaper.assistance-transcript-v1'] as { assetId?: unknown } | undefined;
		if (typeof transcript?.assetId === 'string') trackAssets.add(transcript.assetId);
	}
	const sources = new Map(project.sources.map(source => [source.id, source]));
	return normalizeAssistanceAssetReferencesV1(project.assistanceAssets ?? []).slice().reverse().filter(
		(reference): reference is AssistanceTranscriptAssetReferenceV1 => reference.kind === 'transcript-v1'
			&& (reference.recipeId === RENDERED_TRANSCRIPT_RECIPE || trackAssets.has(reference.id))
			&& (!sourceIds || sourceIds.has(reference.sourceId))
			&& sources.get(reference.sourceId)?.contentSha256 === reference.sourceSha256,
	);
}

export async function readTranscriptSourceBodies(
	references: readonly AssistanceTranscriptAssetReferenceV1[],
	store: { loadMediaAsset(key: string): PromiseLike<unknown> | unknown },
	assertCurrent: () => void,
): Promise<LoadedTranscriptBody[]> {
	const bodies: LoadedTranscriptBody[] = [];
	const decoder = new TextDecoder('utf-8', { fatal: true });
	for (const reference of references) {
		const stored = await store.loadMediaAsset(reference.body.storageKey);
		assertCurrent();
		if (stored === null || stored === undefined) continue;
		const bytes = stored instanceof Blob ? new Uint8Array(await stored.arrayBuffer())
			: stored instanceof Uint8Array ? stored : stored instanceof ArrayBuffer ? new Uint8Array(stored) : null;
		assertCurrent();
		if (!bytes || bytes.byteLength !== reference.body.byteLength || bytesToHex(sha256(bytes)) !== reference.body.sha256) {
			throw new Error('The stored transcript failed its integrity check.');
		}
		const transcript = createAssistanceTranscript(JSON.parse(decoder.decode(bytes)) as TranscriptDraft);
		if (transcript.sourceId !== reference.sourceId || transcript.segments.some(segment =>
			segment.startFrame < reference.sourceStartFrame || segment.endFrame > reference.sourceEndFrame)) {
			throw new Error('The stored transcript does not match its audio source.');
		}
		bodies.push({
			assetId: reference.id, transcript, reference, rendered: reference.recipeId === RENDERED_TRANSCRIPT_RECIPE,
			sourceRange: { start: reference.sourceStartFrame, end: reference.sourceEndFrame },
		});
	}
	return bodies;
}
