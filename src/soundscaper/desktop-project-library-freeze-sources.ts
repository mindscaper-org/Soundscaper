/* SPDX-License-Identifier: AGPL-3.0-only */

import { exactRecordIdIndex } from '../common/editor/exact-record-id-index.ts';
import type { ScapeAudioSource } from '../common/editor/scape-archive-media.ts';
import { readSessionSnapshots, sessionSnapshotProjects, type SessionSnapshot } from '../common/editor/session-snapshots.ts';
import type { SoundscaperDesktopBody } from './desktop-project-library-renderer-contract.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';

export interface DesktopFreezeSource extends ScapeAudioSource {
	readonly storageKey: string;
	readonly sampleRate: number;
	readonly mimeType: string;
	readonly contentSha256: string;
}

export type DesktopFreezeSourceReader = (body: Readonly<SoundscaperDesktopBody>) => DesktopFreezeSource;

/** A validated snapshot without a Freeze declaration has no managed PCM body to plan. */
export function desktopFreezeSnapshotProjects(project: SoundscaperProject) {
	const snapshots = (project.metadata.sessionSnapshots as readonly SessionSnapshot[] | undefined) ?? [];
	const selected = snapshots.filter(({ state }) => (state.tracks as readonly object[]).some(track => Object.hasOwn(track, 'audioFreeze')));
	if (!selected.length) return [];
	return sessionSnapshotProjects(selected.length === snapshots.length ? project
		: { ...project, metadata: { ...project.metadata, sessionSnapshots: selected } });
}

/** Freeze descriptors use the source ID visible inside each saved snapshot. An exact body inventory scopes the index. */
export function createDesktopFreezeSourceReader(
	project: SoundscaperProject, bodies?: readonly Readonly<SoundscaperDesktopBody>[],
): DesktopFreezeSourceReader {
	let index: ReturnType<typeof indexFreezeSources> | undefined;
	return (body) => {
		index ??= indexFreezeSources(project, bodies);
		const physicalIds = index.aliases.get(body.sourceId);
		let source: DesktopFreezeSource | undefined;
		let known = false;
		for (const id of physicalIds ? [body.sourceId, ...physicalIds] : [body.sourceId]) {
			const candidate = index.byId.get(id);
			if (candidate === null) throw ambiguous(body);
			if (!candidate) continue;
			known = true;
			if (candidate.kind !== 'audio' || candidate.storageKey !== body.storageKey
				|| candidate.contentSha256 !== body.sha256 || typeof candidate.mimeType !== 'string'
				|| typeof candidate.sampleRate !== 'number') continue;
			const admitted = candidate as unknown as DesktopFreezeSource;
			if (source && !sameGeometry(source, admitted)) throw ambiguous(body);
			source ??= admitted;
		}
		if (!source) {
			if (!known) throw ambiguous(body);
			throw new Error(`Freeze source ${body.sourceId} changed its exact desktop identity.`);
		}
		return source.id === body.sourceId ? source : { ...source, id: body.sourceId };
	};
}

function indexFreezeSources(project: SoundscaperProject, bodies?: readonly Readonly<SoundscaperDesktopBody>[]) {
	const logicalIds = bodies && new Set(bodies.map(({ sourceId }) => sourceId));
	const candidateIds = logicalIds && new Set(logicalIds);
	const aliases = new Map<string, Set<string>>();
	for (const snapshot of readSessionSnapshots(project)) {
		for (const [sourceId, logicalId] of Object.entries(snapshot.sourceBindings ?? {})) {
			if (sourceId === logicalId || (logicalIds && !logicalIds.has(logicalId))) continue;
			const physical = aliases.get(logicalId) ?? new Set<string>();
			physical.add(sourceId);
			aliases.set(logicalId, physical);
			candidateIds?.add(sourceId);
		}
	}
	const byId = exactRecordIdIndex(candidateIds
		? project.sources.filter(({ id }) => candidateIds.has(id)) : project.sources);
	return { byId, aliases };
}

function sameGeometry(left: DesktopFreezeSource, right: DesktopFreezeSource): boolean {
	return left.frameCount === right.frameCount && left.channelCount === right.channelCount
		&& left.chunkFrames === right.chunkFrames && left.sampleRate === right.sampleRate;
}

function ambiguous(body: Readonly<SoundscaperDesktopBody>): Error {
	return new Error(`Freeze source ${body.sourceId} is missing or ambiguous.`);
}
