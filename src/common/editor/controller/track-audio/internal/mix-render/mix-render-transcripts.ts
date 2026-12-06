/* SPDX-License-Identifier: AGPL-3.0-only */

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import {
	ASSISTANCE_TRANSCRIPT_BODY_MIME_TYPE_V1,
	ASSISTANCE_TRANSCRIPT_STORAGE_KEY_PREFIX_V1,
	createAssistanceAssetReferenceV1,
	type AssistanceTranscriptAssetReferenceV1,
} from '../../../../assistance/assistance-asset-reference-v1.ts';
import { publishTranscriptBody, type TranscriptBodyStore } from '../../../../assistance/transcript-body-storage.ts';
import {
	readTranscriptSourceBodies, RENDERED_TRANSCRIPT_RECIPE, visibleTranscriptReferences,
	type LoadedTranscriptBody,
} from '../../../../assistance/transcript-source-bodies.ts';
import { createAssistanceTranscript, type TranscriptSegment, type TranscriptWord } from '../../../../assistance/transcript.ts';
import { resolveRuntimeClipProjection, type RuntimeClipProjection } from '../../../../runtime-clip-projection.ts';
import { projectTranscriptRenderTokens, type ProjectedTranscriptRenderToken } from '../../../../transcript-editing.ts';
import type { OwnedMediaAssetPublication } from '../../../../storage/media-asset-write-contract.ts';
import type { ControllerProject, ControllerSource, ControllerTrack } from '../../track-domain-types.ts';

interface TranscriptGroup {
	readonly body: LoadedTranscriptBody;
	readonly startFrame: number;
	readonly endFrame: number;
	readonly segments: Map<TranscriptSegment, ProjectedTranscriptRenderToken[]>;
}

interface TranscriptRenderJob {
	readonly targetTracks: readonly ControllerTrack[];
	readonly plan: { readonly startFrame: number; readonly endFrame: number };
}

export async function prepareMixRenderTranscripts(
	project: ControllerProject,
	jobs: readonly TranscriptRenderJob[],
	store: Partial<TranscriptBodyStore>,
	assertCurrent: () => void,
) {
	const clipIds = new Set(jobs.flatMap(job => job.targetTracks.flatMap(track => track.clipIds ?? [])));
	const clipsBySource = new Map<string, RuntimeClipProjection[]>();
	for (const clip of project.clips) {
		if (!clipIds.has(clip.id)) continue;
		const projected = resolveRuntimeClipProjection(project, clip);
		const occurrences = clipsBySource.get(clip.sourceId);
		if (occurrences) occurrences.push(projected);
		else clipsBySource.set(clip.sourceId, [projected]);
	}
	const references = visibleTranscriptReferences(project, new Set(clipsBySource.keys())).filter(reference =>
		clipsBySource.get(reference.sourceId)!.some(clip =>
			clip.sourceStartFrame < reference.sourceEndFrame && clip.sourceEndFrame > reference.sourceStartFrame,
		),
	);
	if (!references.length) return null;
	if (!hasTranscriptBodyStore(store)) throw new Error('Mix and Render requires persistent transcript storage.');
	const bodies = await readTranscriptSourceBodies(references, store, assertCurrent);
	if (bodies.length !== references.length) throw new Error('A transcript body for Mix and Render is unavailable.');
	const byId = new Map(bodies.map(body => [body.assetId, body]));

	const groupsByJob = jobs.map(job => {
		const groups = new Map<string, TranscriptGroup>();
		const trackIds = new Set(job.targetTracks.map(track => track.id));
		projectTranscriptRenderTokens(project, bodies, trackIds, token => {
			const key = JSON.stringify([token.clipId, token.body.assetId, token.cycle]);
			let group = groups.get(key);
			if (!group) {
				group = {
					body: byId.get(token.body.assetId)!,
					startFrame: Math.max(job.plan.startFrame, token.sourceRange.start),
					endFrame: Math.min(job.plan.endFrame, token.sourceRange.end),
					segments: new Map(),
				};
				groups.set(key, group);
			}
			const tokens = group.segments.get(token.segment);
			if (tokens) tokens.push(token);
			else group.segments.set(token.segment, [token]);
		});
		return [...groups.values()];
	});
	return {
		hasTranscripts: (index: number) => groupsByJob[index]!.length > 0,
		publish: (index: number, source: ControllerSource, createId: (prefix: string) => string,
			staged: OwnedMediaAssetPublication[]) => publishMixRenderTranscripts(
			source, groupsByJob[index]!, jobs[index]!.plan.startFrame, store, createId, staged, assertCurrent,
		),
	};
}

function hasTranscriptBodyStore(store: Partial<TranscriptBodyStore>): store is TranscriptBodyStore {
	return typeof store.loadMediaAsset === 'function' && typeof store.getMediaAssetMetadata === 'function'
		&& typeof store.beginMediaAssetWrite === 'function';
}

async function publishMixRenderTranscripts(
	source: ControllerSource,
	groups: readonly TranscriptGroup[],
	origin: number,
	store: TranscriptBodyStore,
	createId: (prefix: string) => string,
	staged: OwnedMediaAssetPublication[],
	assertCurrent: () => void,
): Promise<AssistanceTranscriptAssetReferenceV1[]> {
	const references: AssistanceTranscriptAssetReferenceV1[] = [];
	if (!groups.length) return references;
	if (typeof source.contentSha256 !== 'string') throw new Error('The rendered audio has no authenticated content identity.');
	for (const group of groups) {
		const parent = group.body.reference;
		const segments = [...group.segments.values()].map(tokens => renderSegment(tokens, origin))
			.sort((left, right) => left.startFrame - right.startFrame);
		for (const layer of partitionSegments(segments)) {
			const { language, modelId } = group.body.transcript;
			const body = createAssistanceTranscript({ sourceId: source.id, sampleRate: source.sampleRate, language, modelId, segments: layer });
			const bytes = new TextEncoder().encode(JSON.stringify(body));
			const digest = bytesToHex(sha256(bytes));
			const reference = createAssistanceAssetReferenceV1({
				...parent,
				id: createId('rendered-transcript'), sourceId: source.id, sourceSha256: source.contentSha256,
				sourceStartFrame: group.startFrame - origin, sourceEndFrame: group.endFrame - origin,
				sourceVideoTimingSha256: null, recipeId: RENDERED_TRANSCRIPT_RECIPE, recipeVersion: 1,
				body: {
					storageKey: `${ASSISTANCE_TRANSCRIPT_STORAGE_KEY_PREFIX_V1}${digest}`,
					mimeType: ASSISTANCE_TRANSCRIPT_BODY_MIME_TYPE_V1, byteLength: bytes.byteLength, sha256: digest,
				},
			});
			const owned = await publishTranscriptBody(store, { reference, bytes });
			if (owned) staged.push(owned);
			assertCurrent();
			references.push(reference);
		}
	}
	return references;
}

function renderSegment(tokens: readonly ProjectedTranscriptRenderToken[], origin: number): TranscriptSegment {
	const { segment, segmentRange } = tokens[0]!;
	const startFrame = segmentRange.start - origin;
	const endFrame = segmentRange.end - origin;
	const words: TranscriptWord[] = [];
	for (const token of tokens.slice().sort((left, right) => left.startFrame - right.startFrame)) {
		if (!token.word) continue;
		// Adjacent source words can share a boundary frame after time compression.
		const start = Math.max(token.startFrame - origin, words.at(-1)?.endFrame ?? startFrame);
		words.push({
			...token.word, startFrame: start, endFrame: Math.max(start, token.endFrame - origin),
		});
	}
	return {
		startFrame, endFrame, speaker: segment.speaker, words,
		text: words.length && words.length !== segment.words.length
			? words.map(word => word.text).join(' ') : segment.text,
	};
}

function partitionSegments(segments: readonly TranscriptSegment[]): TranscriptSegment[][] {
	const layers: TranscriptSegment[][] = [];
	for (const segment of segments) {
		const layer = layers.find(layer => layer.at(-1)!.endFrame <= segment.startFrame);
		if (layer) layer.push(segment);
		else layers.push([segment]);
	}
	return layers;
}
