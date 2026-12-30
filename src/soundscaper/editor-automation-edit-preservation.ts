/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	replaceAutomationLaneTimelineIntervalV21,
	type AutomationLaneTimelineReplacementV21,
} from '../common/editor/automation-lane-interval-edit-v21.ts';
import type { AutomationLaneV21 } from '../common/editor/automation-lane-v21.ts';
import { clipboardContainsVideo, pasteSpanForTrack } from '../common/editor/commands/clipboard-time-runtime.js';
import type { AudioEditorCommand } from '../common/editor/commands/protocol.ts';
import { mergeEditingRanges } from '../common/editor/commands/editing-selection-authority.ts';
import { clipOwnerIndex, createRelatedClipReader, firstById, requireIndexedClip } from '../common/editor/commands/editing-work-index.ts';
import { renderedClipGeometrySteps, renderedClipPlacement, renderedClipRipplePlacements } from '../common/editor/commands/rendered-clip-geometry.ts';
import {
	resolveRangeSequenceGeometry,
	type RangeSampleSpan,
} from '../common/editor/commands/range-sequence-geometry.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { resolveRuntimeProjectProjection, type RuntimeClipProject } from '../common/editor/runtime-clip-projection.ts';
import { sameProjectSnapshot } from '../common/editor/storage/project-snapshot-equality.ts';
import { isNonArrayObject } from '../common/foundation/non-array-object.ts';
import { isSafeIntegerInRange } from '../common/foundation/safe-integer-range.ts';

interface PlannedAutomationEditsV21 {
	readonly byTrackId: ReadonlyMap<string, readonly AutomationLaneTimelineReplacementV21[]>;
	/** Null means an all-track command exposed incompatible sequence maps. */
	readonly global: readonly AutomationLaneTimelineReplacementV21[] | null;
}

type DataRecord = Record<string, unknown>;

/** Multi-track processing emits one replacement per track, with one common programme edit. */
export function preserveGlobalAutomationAfterReplacementBatch(
	previous: SoundscaperProject,
	commanded: SoundscaperProject,
	command: Extract<AudioEditorCommand, { type: 'batch' }>,
): Readonly<Record<string, unknown>> {
	if (!commanded.automationLanes.length) return commanded;
	const commands = replacementBatchLeaves(command);
	if (!commands) return commanded;
	const addressedTrackId = createAddressedTrackSelector(previous, commanded.automationLanes);
	const programmeLanes = commanded.automationLanes.filter(lane => addressedTrackId(lane) === null);
	if (!programmeLanes.length) return commanded;
	if (command.commands.some(child => child.type === 'batch')) {
		// A complete inner batch may already have applied this programme edit.
		const openingLanes = new Map(previous.automationLanes.map(lane => [lane.id, lane]));
		if (programmeLanes.some(lane => !sameProjectSnapshot(openingLanes.get(lane.id), lane))) return commanded;
	}
	const replacements = commands.filter(child => child.type === 'range/replace');
	const replacement = replacements[0];
	let replacementClips: ReadonlyMap<string, DataRecord> | undefined;
	if (replacements.length > 1) {
		const replacementIds = new Set(replacements.map(({ clipId }) => clipId));
		const clips = commanded.clips.filter(({ id }) => replacementIds.has(id));
		replacementClips = firstById(resolveAutomationClips(commanded, clips));
	}
	const firstReplacementPlan = replacement ? planAutomationEdits(previous, commanded, replacement, replacementClips) : undefined;
	const replacementEdit = firstReplacementPlan && [...firstReplacementPlan.byTrackId.values()][0]?.[0];
	const byTrackId = new Map<string, readonly AutomationLaneTimelineReplacementV21[]>();
	for (const child of commands) {
		if (child.type === 'selection/set') continue;
		const plan = (child === replacement ? firstReplacementPlan : undefined)
			?? planAutomationEdits(previous, commanded, child, replacementClips);
		// A child that already edited the complete programme must not move it twice.
		if (plan.global === null || plan.global.length) return commanded;
		for (const [trackId, edits] of plan.byTrackId) {
			if (byTrackId.has(trackId)) return commanded;
			// A silent target expresses the same suffix move as an insertion or deletion
			// at the selection end. The processed material owns the programme interval.
			byTrackId.set(trackId, replacementEdit && child.type !== 'range/replace' && edits.length === 1
				&& isSilentReplacementSuffix(edits[0]!, replacementEdit) ? [replacementEdit] : edits);
		}
	}
	if (!coversEveryMediaTrack(previous, [...byTrackId.keys()])) return commanded;
	const edits = commonEditSeries(byTrackId);
	if (edits === null) throw new RangeError('All-track automation cannot reconcile distinct sequence interval maps.');
	const options = { sampleRate: previous.sampleRate, tempoMap: previous.tempoMap };
	return { ...commanded, automationLanes: commanded.automationLanes.map(lane => (
		addressedTrackId(lane) !== null ? lane : edits.reduce((current, edit) => (
			edit.endFrame - edit.startFrame === edit.insertedDurationFrames ? current
				: replaceAutomationLaneTimelineIntervalV21(current, edit, options)
		), lane)
	)) };
}

function replacementBatchLeaves(command: AudioEditorCommand): readonly AudioEditorCommand[] | null {
	const leaves: AudioEditorCommand[] = [];
	const collect = (child: AudioEditorCommand): boolean => {
		if (child.type === 'batch') return child.commands.every(collect);
		if (child.type !== 'range/replace' && child.type !== 'range/ripple-delete' && child.type !== 'selection/set'
			&& !(child.type === 'clipboard/paste' && child.mode === 'insert-track')) return false;
		leaves.push(child);
		return true;
	};
	return collect(command) ? leaves : null;
}

function isSilentReplacementSuffix(edit: AutomationLaneTimelineReplacementV21, replacement: AutomationLaneTimelineReplacementV21): boolean {
	const delta = replacement.insertedDurationFrames - (replacement.endFrame - replacement.startFrame);
	return edit.endFrame === replacement.endFrame && (delta >= 0
		? edit.startFrame === edit.endFrame && edit.insertedDurationFrames === delta
		: edit.startFrame === replacement.endFrame + delta && edit.insertedDurationFrames === 0);
}

/** Apply only command-declared timeline geometry to surviving baseline lanes. */
export function preserveAutomationLanesAfterInheritedCommand(
	previous: SoundscaperProject,
	commanded: Readonly<Record<string, unknown>>,
	command: AudioEditorCommand,
	lanes: readonly AutomationLaneV21[],
): readonly AutomationLaneV21[] {
	if (!lanes.length) return lanes;
	const plan = planAutomationEdits(previous, commanded, command);
	if (plan.byTrackId.size === 0 && plan.global?.length === 0) return lanes;
	const addressedTrackId = createAddressedTrackSelector(previous, lanes);
	if (plan.global === null && lanes.some((lane) => addressedTrackId(lane) === null)) {
		throw new RangeError('All-track automation cannot reconcile distinct sequence interval maps.');
	}
	const options = { sampleRate: previous.sampleRate, tempoMap: previous.tempoMap };
	return lanes.map((lane) => {
		const trackId = addressedTrackId(lane);
		const edits = trackId === null ? plan.global ?? [] : plan.byTrackId.get(trackId) ?? [];
		return edits.reduce((current, edit) => (
			edit.endFrame - edit.startFrame === edit.insertedDurationFrames ? current
				: replaceAutomationLaneTimelineIntervalV21(current, edit, options)
		), lane);
	});
}

function planAutomationEdits(
	previous: SoundscaperProject,
	commanded: Readonly<Record<string, unknown>>,
	command: AudioEditorCommand,
	replacementClips?: ReadonlyMap<string, DataRecord>,
): PlannedAutomationEditsV21 {
	if (command.type === 'range/ripple-delete') {
		return rangePlan(previous, command.trackIds ?? mediaTrackIds(previous), {
			startFrame: command.startFrame,
			endFrame: command.endFrame,
			insertedDurationFrames: 0,
		}, true);
	}
	if (command.type === 'range/replace') {
		const replacement = replacementClips ? replacementClips.get(command.clipId)
			: resolvedRangeReplacementClip(commanded, command.clipId);
		if (!replacement) throw new RangeError('A range replacement did not publish its replacement clip.');
		return trackPlan(command.trackId, {
			startFrame: command.startFrame,
			endFrame: command.endFrame,
			insertedDurationFrames: positiveSafeInteger(
				replacement.durationFrames, 'replacement clip.durationFrames',
			),
		});
	}
	if (command.type === 'clipboard/paste'
		&& (command.mode === 'insert-track' || command.mode === 'insert-all')) {
		return clipboardInsertPlan(previous, command);
	}
	if (command.type === 'edit/insert') {
		return rangePlan(previous, command.trackIds, {
			startFrame: command.startFrame,
			endFrame: command.endFrame,
			insertedDurationFrames: command.endFrame - command.startFrame,
		}, true, true);
	}
	if (command.type === 'clip/remove-many' && command.rippleMode === 'track') {
		return removedClipPlan(previous, commanded);
	}
	if (command.type === 'clip/render-replace-many') {
		if (command.rippleMode === 'none') return emptyPlan();
		return renderedClipReplacementPlan(previous, command);
	}
	if (command.type === 'project-bin/replace-media' && command.shortfallMode === 'contract-gaps') {
		return binReplacementPlan(previous, commanded, command);
	}
	return emptyPlan();
}

/** Replacement closes only the removed source tails, independently on each track. */
function binReplacementPlan(
	previous: SoundscaperProject,
	commanded: RuntimeClipProject,
	command: Extract<AudioEditorCommand, { type: 'project-bin/replace-media' }>,
): PlannedAutomationEditsV21 {
	const affectedSources = new Set(command.replacements.map(({ oldSourceId }) => oldSourceId));
	const affectedClips = previous.clips.filter(clip => affectedSources.has(clip.sourceId));
	if (!affectedClips.length) return emptyPlan();
	const affectedIds = new Set(affectedClips.map(({ id }) => id));
	const replacementClips = recordArray(commanded.clips, 'project.clips').filter(clip => affectedIds.has(String(clip.id)));
	const nextById = new Map(resolveAutomationClips(commanded, replacementClips).map(clip => [String(clip.id), clip]));
	const owners = trackOwnership(previous, affectedIds);
	const byTrackId = new Map<string, AutomationLaneTimelineReplacementV21[]>();
	for (const clip of resolveAutomationClips(previous, affectedClips)) {
		const trackId = owners.get(String(clip.id));
		if (!trackId) continue;
		const next = nextById.get(String(clip.id));
		const endFrame = clipEnd(clip);
		const retained = next ? positiveSafeInteger(next.durationFrames, 'replacement clip.durationFrames') : 0;
		const startFrame = safeAdd(clipStart(clip), retained);
		if (startFrame >= endFrame) continue;
		const edits = byTrackId.get(trackId) ?? [];
		edits.push({ startFrame, endFrame, insertedDurationFrames: 0 });
		byTrackId.set(trackId, edits);
	}
	for (const [trackId, edits] of byTrackId) byTrackId.set(trackId, mergeEditingRanges(edits).reverse().map(range => ({
		startFrame: range.startFrame, endFrame: range.endFrame, insertedDurationFrames: 0,
	})));
	return { byTrackId, global: [] };
}

function resolveAutomationClips<Clip extends DataRecord>(
	{ schemaFamily, schemaVersion, sampleRate, tempoMap, primarySequenceId, sequences }: RuntimeClipProject,
	clips: readonly Clip[],
) {
	return resolveRuntimeProjectProjection({ schemaFamily, schemaVersion, sampleRate, tempoMap, primarySequenceId, sequences, clips }).clips;
}

function rangePlan(
	project: SoundscaperProject,
	trackIds: readonly string[],
	base: AutomationLaneTimelineReplacementV21,
	allowGlobal: boolean,
	insertion = false,
): PlannedAutomationEditsV21 {
	const geometry = resolveRangeSequenceGeometry(project, trackIds, base);
	const fallbackSpan = sampleSpan(base);
	const byTrackId = new Map<string, readonly AutomationLaneTimelineReplacementV21[]>();
	for (const trackId of trackIds) {
		const resolved = geometry.trackRanges.get(trackId);
		if (resolved === null && !insertion) {
			// Ripple delete skips a range that collapses on the picture grid.
			byTrackId.set(trackId, []);
			continue;
		}
		const span = resolved ?? fallbackSpan;
		byTrackId.set(trackId, [insertion ? {
			startFrame: span.startFrame,
			endFrame: span.startFrame,
			insertedDurationFrames: span.durationFrames,
		} : {
			startFrame: span.startFrame,
			endFrame: span.endFrame,
			insertedDurationFrames: base.insertedDurationFrames,
		}]);
	}
	const global = allowGlobal && coversEveryMediaTrack(project, trackIds)
		? commonEditSeries(byTrackId)
		: [];
	return { byTrackId, global };
}

function clipboardInsertPlan(
	project: SoundscaperProject,
	command: Extract<AudioEditorCommand, { readonly type: 'clipboard/paste' }>,
): PlannedAutomationEditsV21 {
	const scale = project.sampleRate / command.clipboard.sampleRate;
	if (!Number.isFinite(scale) || scale <= 0) throw new RangeError('The clipboard sample rate is invalid.');
	const durationFrames = Math.max(1, Math.round(command.clipboard.durationFrames * scale));
	const targetIds = new Set(command.clipboard.tracks.map((track) => (
		command.trackMap?.[track.sourceTrackId] || track.sourceTrackId
	)));
	const collisionTrackIds = new Set(command.collisionTrackIds ?? []);
	const trackIds = project.tracks.flatMap(track => {
		if (!Array.isArray(track.clipIds)) return [];
		if (collisionTrackIds.has(track.id)) return [track.id];
		// Empty lanes have no collision clips and can still carry authored automation.
		const addressed = command.mode === 'insert-all' || targetIds.has(track.id);
		return addressed && (collisionTrackIds.size === 0 || track.clipIds.length === 0) ? [track.id] : [];
	});
	const conform = clipboardContainsVideo(command.clipboard) as boolean;
	const byTrackId = new Map<string, readonly AutomationLaneTimelineReplacementV21[]>();
	for (const trackId of trackIds) {
		const span = pasteSpanForTrack(
			project, trackId, command.atFrame, durationFrames, conform,
		) as RangeSampleSpan;
		byTrackId.set(trackId, [{
			startFrame: span.startFrame,
			endFrame: span.startFrame,
			insertedDurationFrames: span.durationFrames,
		}]);
	}
	const global = command.mode === 'insert-all' && coversEveryMediaTrack(project, trackIds)
		? commonEditSeries(byTrackId)
		: [];
	return { byTrackId, global };
}

function removedClipPlan(
	previous: SoundscaperProject,
	commanded: Readonly<Record<string, unknown>>,
): PlannedAutomationEditsV21 {
	const surviving = new Set(recordArray(commanded.clips, 'commanded.clips').map(({ id }) => String(id)));
	// The admitted result identifies the removed group, including any linked companions.
	const removed = previous.clips.filter(({ id }) => !surviving.has(id));
	if (removed.length === 0) return emptyPlan();
	const trackByClipId = trackOwnership(previous, new Set(removed.map(({ id }) => id)));
	const byTrackId = new Map<string, AutomationLaneTimelineReplacementV21[]>();
	for (const clip of resolveAutomationClips(previous, removed)) {
		const id = String(clip.id);
		const trackId = trackByClipId.get(id);
		if (!trackId) continue;
		const startFrame = nonNegativeSafeInteger(clip.timelineStartFrame, `clip ${id}.timelineStartFrame`);
		const durationFrames = positiveSafeInteger(clip.durationFrames, `clip ${id}.durationFrames`);
		const edits = byTrackId.get(trackId) ?? [];
		edits.push({ startFrame, endFrame: safeAdd(startFrame, durationFrames), insertedDurationFrames: 0 });
		byTrackId.set(trackId, edits);
	}
	for (const [trackId, edits] of byTrackId) byTrackId.set(trackId, mergeEditingRanges(edits).reverse().map(range => ({
		startFrame: range.startFrame, endFrame: range.endFrame, insertedDurationFrames: 0,
	})));
	return { byTrackId, global: [] };
}

function renderedClipReplacementPlan(
	previous: SoundscaperProject,
	command: Extract<AudioEditorCommand, { readonly type: 'clip/render-replace-many' }>,
): PlannedAutomationEditsV21 {
	const tracks = previous.tracks.map(track => ({ id: track.id,
		clipIds: Array.isArray(track.clipIds) ? track.clipIds as readonly string[] : undefined }));
	const owners = clipOwnerIndex(tracks);
	const readRelated = createRelatedClipReader(previous.clips);
	const affectedTracks = new Set(readRelated(command.entries.map(({ clipId }) => clipId)).map(id => {
		const owner = owners.get(id);
		if (!owner) throw new ReferenceError('Rendered clip is not assigned to a track.');
		return owner;
	}));
	// Earlier replacements can move suffix clips used by a later replacement on these tracks.
	const affectedIds = new Set([...affectedTracks].flatMap(({ clipIds }) => clipIds ?? []));
	const clips = resolveAutomationClips(previous, previous.clips.filter(({ id }) => affectedIds.has(id))).map(clip => ({ ...clip }));
	const byId = firstById(clips);
	const entries = command.entries.map(({ clipId, source, insertionFrame }) => {
		const clip = requireIndexedClip(byId, clipId);
		const frameCount = positiveSafeInteger(source.frameCount, 'replacement source.frameCount');
		return { clip, source: { frameCount }, ratio: frameCount / clip.durationFrames, insertionFrame,
			originalStartFrame: clip.timelineStartFrame };
	});
	const byTrackId = new Map<string, AutomationLaneTimelineReplacementV21[]>();
	// Each step sees the same placements as the clip mutation after earlier ripples.
	for (const step of renderedClipGeometrySteps(clips, [...affectedTracks], entries, byId)) {
		const { anchor: startFrame, oldEnd: endFrame, delta, relatedTracks } = step;
		const insertionFrames = step.targets.map(({ insertionFrame, clip, originalStartFrame }) =>
			insertionFrame === undefined ? undefined : insertionFrame + (clip.timelineStartFrame - originalStartFrame));
		const insertionFrame = insertionFrames.find(frame => frame !== undefined);
		if (insertionFrame !== undefined && (!Number.isSafeInteger(insertionFrame)
			|| insertionFrame < startFrame || insertionFrame > endFrame || delta <= 0
			|| insertionFrames.some(frame => frame !== insertionFrame))) {
			throw new RangeError('Joined insertion must retain one valid insertion point and extend its clip.');
		}
		const edit = insertionFrame === undefined ? {
			startFrame, endFrame,
			insertedDurationFrames: endFrame - startFrame + delta,
		} : { startFrame: insertionFrame, endFrame: insertionFrame, insertedDurationFrames: delta };
		for (const { id: trackId } of relatedTracks) {
			const edits = byTrackId.get(trackId) ?? [];
			edits.push(edit);
			byTrackId.set(trackId, edits);
		}
		for (const placement of renderedClipRipplePlacements(step, byId)) placement.clip.timelineStartFrame = placement.timelineStartFrame;
		const targetFrames = firstById(step.targets.map(target => ({ id: target.clip.id, frames: target.source.frameCount })));
		for (const clip of step.related) Object.assign(clip, renderedClipPlacement(step, clip, targetFrames.get(clip.id)?.frames));
	}
	return { byTrackId, global: [] };
}

function commonEditSeries(
	byTrackId: ReadonlyMap<string, readonly AutomationLaneTimelineReplacementV21[]>,
): readonly AutomationLaneTimelineReplacementV21[] | null {
	const series = byTrackId.values();
	const first = series.next().value ?? [];
	for (const candidate of series) {
		if (candidate.length !== first.length) return null;
		for (const [index, edit] of candidate.entries()) {
			const expected = first[index]!;
			if (edit.startFrame !== expected.startFrame || edit.endFrame !== expected.endFrame
				|| edit.insertedDurationFrames !== expected.insertedDurationFrames) return null;
		}
	}
	return first;
}

function createAddressedTrackSelector(project: SoundscaperProject, lanes: readonly AutomationLaneV21[]): (lane: AutomationLaneV21) => string | null {
	let edgeTracks: ReadonlyMap<string, string> | undefined;
	return ({ address }) => {
		if (address.kind !== 'edge') return address.strip.kind === 'track' ? address.strip.id : null;
		edgeTracks ??= addressedEdgeTracks(project, lanes);
		return edgeTracks.get(address.edgeId) ?? null;
	};
}

function addressedEdgeTracks(project: SoundscaperProject, lanes: readonly AutomationLaneV21[]): ReadonlyMap<string, string> {
	const pending = new Set<string>();
	for (const { address } of lanes) if (address.kind === 'edge') pending.add(address.edgeId);
	const tracks = new Map<string, string>();
	for (const { id, source } of project.mixer.edges) {
		if (!pending.delete(id)) continue;
		if (source.kind === 'track') tracks.set(id, source.id);
		if (pending.size === 0) break;
	}
	return tracks;
}

function trackPlan(
	trackId: string,
	edit: AutomationLaneTimelineReplacementV21,
): PlannedAutomationEditsV21 {
	return { byTrackId: new Map([[trackId, [edit]]]), global: [] };
}

function emptyPlan(): PlannedAutomationEditsV21 {
	return { byTrackId: new Map(), global: [] };
}

function coversEveryMediaTrack(project: SoundscaperProject, values: readonly string[]): boolean {
	const requested = new Set(values);
	const all = mediaTrackIds(project);
	return all.length > 0 && all.every((trackId) => requested.has(trackId));
}

function mediaTrackIds(project: SoundscaperProject): string[] {
	return project.tracks.filter((track) => Array.isArray(track.clipIds)).map(({ id }) => String(id));
}

function trackOwnership(project: SoundscaperProject, clipIds: ReadonlySet<string>): ReadonlyMap<string, string> {
	const result = new Map<string, string>();
	for (const track of project.tracks) {
		if (!Array.isArray(track.clipIds)) continue;
		for (const clipId of track.clipIds) {
			const id = String(clipId);
			if (clipIds.has(id)) result.set(id, String(track.id));
		}
	}
	return result;
}

function sampleSpan(value: AutomationLaneTimelineReplacementV21): RangeSampleSpan {
	return {
		startFrame: value.startFrame,
		endFrame: value.endFrame,
		durationFrames: value.endFrame - value.startFrame,
	};
}

function clipStart(clip: DataRecord): number {
	return nonNegativeSafeInteger(clip.timelineStartFrame, `clip ${String(clip.id)}.timelineStartFrame`);
}

function resolvedRangeReplacementClip(project: RuntimeClipProject, clipId: string): DataRecord | undefined {
	const clip = recordArray(project.clips, 'project.clips').find(({ id }) => id === clipId);
	return clip && resolveAutomationClips(project, [clip])[0];
}

function clipEnd(clip: DataRecord): number {
	return safeAdd(clipStart(clip), positiveSafeInteger(
		clip.durationFrames, `clip ${String(clip.id)}.durationFrames`,
	));
}

function recordArray(value: unknown, name: string): DataRecord[] {
	if (!Array.isArray(value)) throw new TypeError(`${name} must be an array.`);
	return value.map((candidate, index) => dataRecord(candidate, `${name}[${index}]`));
}

function dataRecord(value: unknown, name: string): DataRecord {
	if (!isNonArrayObject(value)) throw new TypeError(`${name} must be an object.`);
	return value as DataRecord;
}

function nonNegativeSafeInteger(value: unknown, name: string): number {
	if (!isSafeIntegerInRange(value, 0) || Object.is(value, -0)) {
		throw new RangeError(`${name} must be a non-negative safe integer.`);
	}
	return Number(value);
}

function positiveSafeInteger(value: unknown, name: string): number {
	if (!isSafeIntegerInRange(value, 1)) {
		throw new RangeError(`${name} must be a positive safe integer.`);
	}
	return Number(value);
}

function safeAdd(left: number, right: number): number {
	const result = left + right;
	if (!isSafeIntegerInRange(result, 0)) throw new RangeError('Timeline geometry exceeds the safe integer domain.');
	return result;
}
