/* SPDX-License-Identifier: AGPL-3.0-only */

import { retimedClipSourceStretchFields } from '../clip-source-stretch-memory.ts';
import { scaleClipboardClip } from './clipboard-clip-scaling-runtime.js';
import { assertClipSourceBounds, normalizeClipForProject } from './shared-runtime.js';
import { createClipEditIndex, requireIndexedTrack } from './clip-edit-index.ts';
import { firstById } from './editing-work-index.ts';
import { pastedAudioEffectRack } from './clipboard-audio-effects.ts';
import { existingPasteOverlap, pendingPasteAdmission } from './clipboard-paste-overlap.ts';
import type { CurrentAudioEditorClipboardDescriptor } from './clipboard-command-v2.ts';

interface Clip extends Record<string, unknown> {
	id: string;
	sourceId: string;
	timelineStartFrame: number;
	durationFrames: number;
}
interface Track extends Record<string, unknown> { id: string; clipIds: string[] }
interface Project extends Record<string, unknown> {
	clips: Clip[];
	sources: (Record<string, unknown> & { id: string })[];
	projectBin?: { clips: Clip[] };
}
interface PasteCommand {
	readonly trackMap?: Readonly<Record<string, string>>;
	readonly clipIds?: Readonly<Record<string, string>>;
	readonly groupIds?: Readonly<Record<string, string>>;
	readonly avLinkIds?: Readonly<Record<string, string>>;
	readonly videoEffectIds?: Readonly<Record<string, readonly string[]>>;
}

// The existing JavaScript scaler's optional defaults otherwise infer only null
// and undefined at this strict-TypeScript call boundary.
const scaleClip = scaleClipboardClip as unknown as (
	descriptor: Readonly<Record<string, unknown>>, scale: number, atFrame: number, id: string,
	groupIds: Readonly<Record<string, string>>, avLinkIds: Readonly<Record<string, string>>,
	videoEffectIds: readonly string[] | undefined, targetSequence: unknown, conformedAnchor: unknown,
	project: object,
) => Record<string, unknown>;
const assertSourceBounds = assertClipSourceBounds as unknown as (project: object, clip: Clip, source: unknown) => void;

/** Stage every addition before publication; all indexes are rebuilt after collision edits. */
export function stageClipboardClipAdditions(
	projectValue: object, clipboard: CurrentAudioEditorClipboardDescriptor, command: PasteCommand,
	scale: number, atFrame: number, mode: string, conformedAnchorBySequenceId: ReadonlyMap<string, unknown>,
	trackById: ReadonlyMap<string, Track>, sequenceAt: ((trackId: string) => { readonly id: string }) | null,
): { track: Track; clip: Clip }[] {
	const project = projectValue as Project;
	const additions: { track: Track; clip: Clip }[] = [];
	const clipIds = new Set(project.clips.map(clip => clip.id));
	for (const clip of project.projectBin?.clips ?? []) clipIds.add(clip.id);
	const sources = firstById(project.sources);
	const clipIndex = mode === 'reject' ? createClipEditIndex(project.clips) : null;
	const admissionByTrack = new Map<string, { existing: ReturnType<typeof existingPasteOverlap>; admit: ReturnType<typeof pendingPasteAdmission> }>();
	for (const clipboardTrack of clipboard.tracks || []) {
		const targetTrack = requireIndexedTrack(trackById, command.trackMap?.[clipboardTrack.sourceTrackId] || clipboardTrack.sourceTrackId);
		const targetSequence = sequenceAt?.(targetTrack.id) ?? null;
		const conformedAnchor = targetSequence ? conformedAnchorBySequenceId.get(targetSequence.id) : null;
		for (const descriptor of clipboardTrack.clips || []) {
			const key = descriptor.key as string;
			const id = command.clipIds?.[key];
			if (!id) throw new TypeError(`A stable pasted clip ID is required for ${key}.`);
			if (clipIds.has(id)) throw new RangeError(`Duplicate clip ID: ${id}.`);
			const scaled = scaleClip(
				descriptor, scale, atFrame, id, command.groupIds || {}, command.avLinkIds || {},
				command.videoEffectIds?.[key], targetSequence, conformedAnchor, project,
			);
			const clip = normalizeClipForProject(project, { ...scaled,
				...pastedAudioEffectRack(descriptor.effects, command.trackMap ?? {}, trackById),
				...retimedClipSourceStretchFields(descriptor, Number(project.sampleRate), clipboard.sampleRate),
			}) as Clip;
			assertSourceBounds(project, clip, sources.get(clip.sourceId));
			if (clipIndex) {
				let admission = admissionByTrack.get(targetTrack.id);
				if (!admission) {
					const existing = targetTrack.clipIds.map(clipId => clipIndex.require(clipId));
					admission = { existing: existingPasteOverlap(existing, clipboardTrack.clips?.length ?? 0), admit: pendingPasteAdmission() };
					admissionByTrack.set(targetTrack.id, admission);
				}
				if (admission.existing(clip) || !admission.admit(clip)) {
					throw new RangeError(`Clip overlaps existing material on track ${targetTrack.id}.`);
				}
			}
			// Pending IDs intentionally remain unreserved: persisted command admission
			// retains its authority over duplicate IDs within this staged command.
			additions.push({ track: targetTrack, clip });
		}
	}
	return additions;
}
