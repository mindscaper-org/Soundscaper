/* SPDX-License-Identifier: AGPL-3.0-only */

import { compareCodeUnits } from '../code-unit-order.ts';
import { adoptMidiTransferContext, midiTransferExtensions } from './midi-transfer-context.ts';
import { commandIdentity, setCommandIdentity } from './command-identity-map.ts';
import {
	assertFrame,
	clipEndFrame,
	createStableId,
	normalizeFrameRange,
} from '../project.js';
import {
	hasCoreEditingProjectAuthority,
	hasProjectBinMediaAuthority,
	hasSequenceGeometryProjectAuthority,
	isTakeCompProjectSchema,
	isTimelineAnnotationProjectSchema,
} from '../project-schema-version.ts';
import {
	collectRelatedClipIds,
} from './clip-basic-runtime.js';
import {
	assertPasteSequenceMaps,
	createAnnotationPasteGeometry,
	preparePasteAnnotationMaps,
} from './clipboard-annotation-command.ts';
import {
	clipboardContainsVideo,
	conformedPasteAnchors,
	pasteSpanForSequence,
	pasteSpanForTrack,
	pasteTrackGroups,
} from './clipboard-time-runtime.js';
import {
	cloneBreakpointMap,
	cloneRational,
} from './clipboard-clip-scaling-runtime.js';
import {
	createTimelineAnnotationClipboardDescriptors,
	stageTimelineAnnotationClipboardPaste,
} from './timeline-annotation-clipboard.ts';
import {
	createTakeCompClipboardGroups,
	prepareTakeCompClipboardPasteIds,
	stageTakeCompClipboardPaste,
	prepareTakeCompClipboardPasteIdsFromAdmittedContent,
	stageTakeCompClipboardPasteFromAdmittedContent,
} from './take-comp-clipboard.ts';
import {
	collectAvLinkedClipIds,
	collectLinkedTrackRippleTargets,
	deleteRange,
	prepareRangeDeleteCommand,
	processTrackRange,
} from './range-runtime.js';
import {
	assertUnusedClipId,
	normalizeClipForProject,
	prepareVideoEffectIds,
	requireClip,
	requireClipTrack,
	requireTrack,
	segmentOfClip,
	sortTrack,
} from './shared-runtime.js';
import { firstById } from './editing-work-index.ts';
import { createClipEditIndex, mediaClipOwnerIndex, readTrackClips, requireIndexedOwner, requireIndexedTrack } from './clip-edit-index.ts';
import { clipboardFeatureFlags, createClipboardSequenceReader } from './clipboard-work-index.ts';
import { stageClipboardClipAdditions } from './clipboard-clip-additions.ts';
import { cloneVideoCompositionCarrierFields } from './video-composition-carrier.ts';

// foundation-edit-matrix: paste
// foundation-edit-matrix: duplicate

/** Fixed named wrappers select clipboard and effect admission. The factory is
 * internal implementation, not a codec option on an editor or session.
 * @template {import('./protocol.ts').AudioEditorClipboard | import('./clipboard-codec-v7.ts').AudioEditorClipboardV7} Clipboard
 * @param {{version: 6 | 7, normalizeClipboard: (value: unknown) => Clipboard, cloneEffects: typeof import('../video-effects.js').cloneVideoEffects, cloneKeyframes: typeof import('./video-keyframe-carrier.ts').cloneVideoKeyframeCarrierFields}} owner
 */
export function createClipboardRuntimeOwner(owner) {
	const prepareTakeIds = owner.version === 7 ? prepareTakeCompClipboardPasteIdsFromAdmittedContent : prepareTakeCompClipboardPasteIds;
	const stageTakes = owner.version === 7 ? stageTakeCompClipboardPasteFromAdmittedContent : stageTakeCompClipboardPaste;
	function createClipboardDescriptor(project, options = {}) {
		const range = normalizeFrameRange(options.startFrame, options.endFrame, 'clipboard range');
		const trackById = firstById(project.tracks);
		const clipIndex = createClipEditIndex(project.clips);
		const requestedTrackIds = options.trackIds || project.tracks.filter((track) => Array.isArray(track.clipIds)).map((track) => track.id);
		const requestedTracks = requestedTrackIds.map((trackId) => requireIndexedTrack(trackById, trackId));
		const baseClipIds = options.clipIds
			? collectRelatedClipIds(project, options.clipIds)
			: requestedTracks.flatMap((track) => track.clipIds.filter((clipId) => {
				const clip = clipIndex.require(clipId);
				return clip.timelineStartFrame < range.endFrame && clipEndFrame(clip) > range.startFrame;
			}));
		const includedClipIds = new Set(collectAvLinkedClipIds(project, baseClipIds));
		const owners = mediaClipOwnerIndex(project.tracks, includedClipIds);
		const trackIdSet = new Set(requestedTrackIds);
		for (const clipId of includedClipIds) trackIdSet.add(requireIndexedOwner(owners, clipId).id);
		const trackIds = project.tracks
			.filter((track) => trackIdSet.has(track.id) && Array.isArray(track.clipIds))
			.map((track) => track.id);
		const pairedLaneGroupIds = new Set();
		const laneGroups = new Map();
		for (const trackId of trackIds) {
			const track = requireIndexedTrack(trackById, trackId);
			if (!track.laneGroupId) continue;
			const tracks = laneGroups.get(track.laneGroupId) || [];
			tracks.push(track);
			laneGroups.set(track.laneGroupId, tracks);
		}
		for (const [laneGroupId, tracks] of laneGroups) {
			if (
				tracks.length === 2
				&& tracks[0].type === 'video'
				&& tracks[1].type === 'audio'
			) pairedLaneGroupIds.add(laneGroupId);
		}
		const currentClipboard = isTimelineAnnotationProjectSchema(project);
		const takeClipboard = isTakeCompProjectSchema(project);
		const { keyframeClipboard, compositionClipboard } = clipboardFeatureFlags(project.clips, project.projectBin?.clips || []);
		const readSequence = currentClipboard ? createClipboardSequenceReader(project, trackById) : null;
		const sequenceByTrackId = currentClipboard
			? new Map(trackIds.map((trackId) => [trackId, readSequence(trackId)]))
			: new Map();
		const sourceSequenceIds = [...new Set([...sequenceByTrackId.values()].map((sequence) => sequence.id))];
		const descriptor = {
			schemaVersion: owner.version === 7 ? 7 : keyframeClipboard ? 6 : compositionClipboard ? 5 : takeClipboard ? 4 : currentClipboard ? 3 : 2,
			sampleRate: project.sampleRate,
			durationFrames: range.durationFrames,
			tracks: trackIds.map((trackId) => {
				const track = requireIndexedTrack(trackById, trackId);
				const clips = track.clipIds.flatMap((clipId) => {
					if (!includedClipIds.has(clipId)) return [];
					const clip = clipIndex.require(clipId);
					const startFrame = Math.max(range.startFrame, clip.timelineStartFrame);
					const endFrame = Math.min(range.endFrame, clipEndFrame(clip));
					if (endFrame <= startFrame) return [];
					const segment = segmentOfClip(project, clip, startFrame, endFrame, startFrame - range.startFrame, clip.id);
					return [{
						key: `${clip.id}:${startFrame}:${endFrame}`,
						kind: segment.kind || 'audio',
						sourceId: segment.sourceId,
						offsetFrame: segment.timelineStartFrame,
						sourceStartFrame: segment.sourceStartFrame,
						durationFrames: segment.durationFrames,
						title: segment.title,
						sourceDurationFrames: segment.sourceDurationFrames,
						trimStartFrames: segment.trimStartFrames,
						trimEndFrames: segment.trimEndFrames,
						groupId: segment.groupId,
						avLinkId: segment.avLinkId || null,
						color: segment.color,
						speedRatio: segment.speedRatio,
						...(segment.coordinateDomain === 'resolved-samples' ? {
							coordinateDomain: segment.coordinateDomain,
						} : {}),
						...(segment.anchor === 'sample' || segment.anchor === 'musical' ? {
							anchor: segment.anchor,
							musicalStartBeat: cloneRational(segment.musicalStartBeat),
							musicalExtent: segment.musicalExtent,
							musicalDurationBeats: cloneRational(segment.musicalDurationBeats),
							warpMap: cloneBreakpointMap(segment.warpMap),
						} : {}),
						...(segment.kind === 'video' ? {
							sequenceId: segment.sequenceId,
							sequenceFrameCount: segment.sequenceFrameCount,
							sourceInFrame: segment.sourceStartFrame,
							sourceFrameCount: segment.sourceDurationFrames,
							retimeMap: cloneBreakpointMap(segment.retimeMap),
						} : {}),
						...(Number.isFinite(segment.gain) ? { gain: segment.gain } : {}),
						...(Number.isSafeInteger(segment.fadeInFrames) ? { fadeInFrames: segment.fadeInFrames } : {}),
						...(Number.isSafeInteger(segment.fadeOutFrames) ? { fadeOutFrames: segment.fadeOutFrames } : {}),
						...(Number.isFinite(segment.fadeInShape) ? { fadeInShape: segment.fadeInShape } : {}),
						...(Number.isFinite(segment.fadeOutShape) ? { fadeOutShape: segment.fadeOutShape } : {}),
						...(typeof segment.reversed === 'boolean' ? { reversed: segment.reversed } : {}),
						...(typeof segment.inverted === 'boolean' ? { inverted: segment.inverted } : {}),
						...(Array.isArray(segment.envelope) ? { envelope: segment.envelope } : {}),
						...(Number.isFinite(segment.pitchCents) ? { pitchCents: segment.pitchCents } : {}),
						...(typeof segment.linkPitchAndTempo === 'boolean' ? { linkPitchAndTempo: segment.linkPitchAndTempo } : {}),
						...(typeof segment.preserveFormants === 'boolean' ? { preserveFormants: segment.preserveFormants } : {}),
						...(typeof segment.stretchToTempo === 'boolean' ? { stretchToTempo: segment.stretchToTempo } : {}),
						...(Array.isArray(segment.effects) ? { effects: structuredClone(segment.effects) } : {}),
						...(typeof segment.effectsActive === 'boolean' ? { effectsActive: segment.effectsActive } : {}),
						opaqueExtensions: structuredClone(midiTransferExtensions(segment, track)),
						...(Number.isSafeInteger(segment.renderCacheRevision) ? {
							renderCacheRevision: segment.renderCacheRevision,
						} : {}),
						...(segment.kind === 'video' && Array.isArray(segment.videoEffects) ? {
							videoEffects: owner.cloneEffects(segment.videoEffects),
						} : {}),
						...cloneVideoCompositionCarrierFields(segment, `Clipboard clip ${segment.id}`),
						...owner.cloneKeyframes(segment, `Clipboard clip ${segment.id}`),
					}];
				});
				return {
					sourceTrackId: track.id,
					sourceTrackName: track.name,
					sourceTrackType: track.type || 'audio',
					...(currentClipboard ? { sourceSequenceId: sequenceByTrackId.get(track.id).id } : {}),
					sourceLaneGroupId: track.laneGroupId && pairedLaneGroupIds.has(track.laneGroupId)
						? track.laneGroupId
						: null,
					clips,
				};
			}),
			...(currentClipboard ? {
				annotations: options.includeTimelineAnnotations === false ? [] : createTimelineAnnotationClipboardDescriptors(project, {
					startFrame: range.startFrame,
					endFrame: range.endFrame,
					sourceSequenceIds,
					annotationIds: options.annotationIds,
				}),
			} : {}),
			...(takeClipboard ? {
				takeGroups: createTakeCompClipboardGroups(project, {
					startFrame: range.startFrame,
					endFrame: range.endFrame,
					trackIds,
				}),
			} : {}),
		};
		return owner.normalizeClipboard(descriptor);
	}

	/** @returns {Omit<Extract<import('./protocol.ts').AudioEditorCommand, {readonly type: 'clipboard/paste'}>, 'clipboard'> & {readonly clipboard: Clipboard}} */
	function preparePasteCommand(clipboard, options = {}, idFactory = createStableId) {
		const normalizedClipboard = owner.normalizeClipboard(clipboard);
		const mode = options.mode || 'reject';
		if (!['reject', 'overlap', 'insert-track', 'insert-all'].includes(mode)) throw new RangeError(`Unsupported paste mode: ${mode}.`);
		const clipIds = {};
		const groupIds = {};
		const avLinkIds = {};
		const videoEffectIds = {};
		for (const track of normalizedClipboard.tracks || []) {
			for (const clip of track.clips || []) {
				clipIds[clip.key] = idFactory('clip');
				if (clip.groupId && !Object.hasOwn(groupIds, clip.groupId)) Object.defineProperty(groupIds, clip.groupId, { value: idFactory('clip-group'), enumerable: true });
				if (clip.avLinkId && !Object.hasOwn(avLinkIds, clip.avLinkId)) Object.defineProperty(avLinkIds, clip.avLinkId, { value: idFactory('av-link'), enumerable: true });
				if (clip.kind === 'video' && clip.videoEffects?.length) {
					videoEffectIds[clip.key] = clip.videoEffects.map(() => idFactory('video-effect'));
				}
			}
		}
		const command = {
			type: 'clipboard/paste',
			clipboard: normalizedClipboard,
			atFrame: assertFrame(options.atFrame ?? 0, 'paste.atFrame'),
			trackMap: { ...(options.trackMap || {}) },
			clipIds,
			groupIds,
			avLinkIds,
			videoEffectIds,
			mode,
			...(options.pasteAsNewClip === false && mode !== 'insert-all' ? { pasteIntoExistingClip: true } : {}),
			splitClipIds: {},
			splitAvLinkIds: {},
		};
		preparePasteAnnotationMaps(normalizedClipboard, options, command, idFactory);
		prepareTakeIds(normalizedClipboard, command, idFactory);
		if (options.project) preparePasteCollisionIds(options.project, command, idFactory, options.rippleTrackIds);
		return command;
	}

	function prepareCut(project, options = {}, idFactory = createStableId) {
		return {
			clipboard: createClipboardDescriptor(project, options),
			command: prepareRangeDeleteCommand(project, { ...options, ripple: Boolean(options.ripple) }, idFactory),
		};
	}

	function pasteClipboard(project, command) {
		const clipboard = owner.normalizeClipboard(command.clipboard);
		const atFrame = assertFrame(command.atFrame, 'paste.atFrame');
		const scale = project.sampleRate / clipboard.sampleRate;
		if (!Number.isFinite(scale) || scale <= 0) throw new RangeError('The clipboard sample rate is invalid.');
		const pastedDurationFrames = Math.max(1, Math.round(clipboard.durationFrames * scale));
		const trackById = firstById(project.tracks);
		const sequenceAt = hasSequenceGeometryProjectAuthority(project) ? createClipboardSequenceReader(project, trackById) : null;
		const conformsToVideoGrid = Boolean(sequenceAt) && clipboardContainsVideo(clipboard);
		const conformedAnchorBySequenceId = conformedPasteAnchors(
			project,
			clipboard,
			command,
			atFrame,
			pastedDurationFrames,
			sequenceAt ?? undefined,
		);
		const mode = command.mode || 'reject';
		if (!['reject', 'overlap', 'insert-track', 'insert-all'].includes(mode)) {
			throw new RangeError(`Unsupported paste mode: ${mode}.`);
		}
		const targetTracks = new Set();
		for (const clipboardTrack of clipboard.tracks || []) {
			const targetTrack = requireIndexedTrack(trackById, command.trackMap?.[clipboardTrack.sourceTrackId] || clipboardTrack.sourceTrackId);
			const sourceTrackType = clipboardTrack.sourceTrackType || clipboardTrack.clips?.[0]?.kind || 'audio';
			if (hasProjectBinMediaAuthority(project) && targetTrack.type !== sourceTrackType) {
				throw new RangeError(`A ${sourceTrackType} clipboard track cannot be pasted into a ${targetTrack.type} track.`);
			}
			targetTracks.add(targetTrack);
		}
		assertPasteSequenceMaps(project, clipboard, command, sequenceAt ?? undefined);
		const pasteGeometry = createAnnotationPasteGeometry(
			project,
			atFrame,
			pastedDurationFrames,
			conformsToVideoGrid,
			conformedAnchorBySequenceId,
		);
		const commitAnnotationPaste = stageTimelineAnnotationClipboardPaste(
			project,
			clipboard,
			command,
			mode,
			pasteGeometry,
		);
		const commitTakePaste = stageTakes(
			project, clipboard, command, mode, scale, pasteGeometry,
		);
		if (mode === 'overlap' && !hasCoreEditingProjectAuthority(project)) {
			const range = normalizeFrameRange(atFrame, atFrame + pastedDurationFrames, 'paste overlap range');
			for (const track of targetTracks) processTrackRange(
				project,
				track,
				range,
				'none',
				command.splitClipIds || {},
				{},
				command.videoEffectIds || {},
			);
		} else if (mode === 'overlap' && command.collisionClipIds?.length) {
			const collisionTrackIds = command.collisionTrackIds || [];
			const groups = pasteTrackGroups(project, collisionTrackIds, conformsToVideoGrid, sequenceAt ?? undefined);
			const clipTrackId = new Map(command.collisionClipIds.map((clipId) => (
				[clipId, requireClipTrack(project, clipId).id]
			)));
			for (const group of groups) {
				const span = pasteSpanForSequence(
					project,
					group.sequence,
					atFrame,
					pastedDurationFrames,
				);
				const trackIdSet = new Set(group.trackIds);
				deleteRange(project, {
					...span,
					trackIds: group.trackIds,
					clipIds: command.collisionClipIds.filter((clipId) => trackIdSet.has(clipTrackId.get(clipId))),
					splitClipIds: command.splitClipIds || {},
					splitAvLinkIds: command.splitAvLinkIds || {},
					videoEffectIds: command.videoEffectIds || {},
				}, 'none');
			}
		} else if (mode === 'insert-track' || mode === 'insert-all') {
			const tracks = command.collisionTrackIds?.length
				? command.collisionTrackIds.map((trackId) => requireIndexedTrack(trackById, trackId))
				: mode === 'insert-all'
					? project.tracks.filter((track) => Array.isArray(track.clipIds))
					: [...targetTracks];
			const affectedClipIds = command.collisionClipIds?.length ? new Set(command.collisionClipIds) : null;
			for (const track of tracks) {
				const span = pasteSpanForTrack(
					project,
					track.id,
					atFrame,
					pastedDurationFrames,
					conformsToVideoGrid,
					sequenceAt ?? undefined,
				);
				insertSpaceOnTrack(
					project,
					track,
					span.startFrame,
					span.durationFrames,
					command.splitClipIds || {},
					command.splitAvLinkIds || {},
					command.videoEffectIds || {},
					affectedClipIds,
				);
			}
		}
		const additions = stageClipboardClipAdditions(
			project, clipboard, command, scale, atFrame, mode, conformedAnchorBySequenceId,
			trackById, sequenceAt,
		);
		const tracksToSort = new Set();
		for (const { track, clip } of additions) {
			project.clips.push(adoptMidiTransferContext(clip, track));
			track.clipIds.push(clip.id);
			if (track.clipIds.length > 1) tracksToSort.add(track);
		}
		const sortLookup = tracksToSort.size > 1 ? { get: createClipEditIndex(project.clips).require } : undefined;
		for (const track of tracksToSort) sortTrack(project, track, sortLookup);
		commitAnnotationPaste();
		commitTakePaste();
	}

	function preparePasteCollisionIds(project, command, idFactory, rippleTrackIds) {
		const scale = project.sampleRate / command.clipboard.sampleRate;
		const durationFrames = Math.max(1, Math.round(command.clipboard.durationFrames * scale));
		const conformsToVideoGrid = hasSequenceGeometryProjectAuthority(project)
			&& clipboardContainsVideo(command.clipboard);
		let clipIndex;
		let directReads = 0;
		const readClip = (id) => {
			// Small pastes can find their material before reaching the end of the catalog.
			if (directReads < 2) {
				directReads += 1;
				return requireClip(project, id);
			}
			return (clipIndex ??= createClipEditIndex(project.clips)).require(id);
		};
		const trackSpans = new Map();
		const spanFor = (trackId) => {
			let span = trackSpans.get(trackId);
			if (!span) {
				span = pasteSpanForTrack(project, trackId, command.atFrame, durationFrames, conformsToVideoGrid);
				trackSpans.set(trackId, span);
			}
			return span;
		};
		const targetIds = new Set((command.clipboard.tracks || []).map((track) => command.trackMap?.[track.sourceTrackId] || track.sourceTrackId));
		if (rippleTrackIds) {
			if (command.mode !== 'insert-track') throw new RangeError('Scoped ripple tracks require insert-track paste.');
			for (const id of rippleTrackIds) { requireTrack(project, id); targetIds.add(id); }
		}
		const targetTracks = command.mode === 'insert-all'
			? project.tracks.filter((track) => Array.isArray(track.clipIds))
			: project.tracks.filter((track) => targetIds.has(track.id) && Array.isArray(track.clipIds));
		let baseClipIds;
		if (command.mode === 'overlap' && hasCoreEditingProjectAuthority(project)) {
			const pastedVideoTrackIds = new Set((command.clipboard.tracks || [])
				.filter((track) => (track.sourceTrackType || track.clips?.[0]?.kind || 'audio') === 'video')
				.map((track) => command.trackMap?.[track.sourceTrackId] || track.sourceTrackId));
			baseClipIds = project.tracks
				.filter((track) => pastedVideoTrackIds.has(track.id))
				.flatMap((track) => {
					let span;
					return track.clipIds.filter((clipId) => {
						const clip = readClip(clipId);
						span ??= spanFor(track.id);
						return clip.timelineStartFrame < span.endFrame && clipEndFrame(clip) > span.startFrame;
					});
				});
		} else {
			baseClipIds = targetTracks.flatMap((track) => track.clipIds);
		}
		const collisionClipIds = command.mode === 'insert-track' || command.mode === 'insert-all'
			? collectLinkedTrackRippleTargets(project, targetTracks.map((track) => track.id)).clipIds
			: collectAvLinkedClipIds(project, baseClipIds);
		const collisionClipIdSet = new Set(collisionClipIds);
		const tracks = project.tracks.filter((track) => (
			Array.isArray(track.clipIds)
			&& (track.clipIds.some((clipId) => collisionClipIdSet.has(clipId)) || rippleTrackIds?.includes(track.id))
		));
		command.collisionClipIds = collisionClipIds;
		command.collisionTrackIds = tracks.map((track) => track.id);
		for (const track of tracks) {
			let span;
			for (const clipId of track.clipIds) {
				if (!collisionClipIdSet.has(clipId)) continue;
				const clip = readClip(clipId);
				span ??= spanFor(track.id);
				const spansBoundary = command.mode === 'overlap'
					? clip.timelineStartFrame < span.startFrame && clipEndFrame(clip) > span.endFrame
					: (command.mode === 'insert-track' || command.mode === 'insert-all')
						&& clip.timelineStartFrame < span.startFrame && clipEndFrame(clip) > span.startFrame;
				if (spansBoundary) {
					setCommandIdentity(command.splitClipIds, clip.id, idFactory('clip'));
					const effectIds = prepareVideoEffectIds(clip, idFactory);
					if (effectIds) setCommandIdentity(command.videoEffectIds, commandIdentity(command.splitClipIds, clip.id), effectIds);
					if (clip.avLinkId && !commandIdentity(command.splitAvLinkIds, clip.avLinkId)) {
						setCommandIdentity(command.splitAvLinkIds, clip.avLinkId, idFactory('av-link'));
					}
				}
			}
		}
	}

	function insertSpaceOnTrack(
		project,
		track,
		atFrame,
		durationFrames,
		splitClipIds,
		splitAvLinkIds = {},
		videoEffectIds = {},
		affectedClipIds = null,
	) {
		const originals = readTrackClips(project, track);
		const replacements = [];
		const deletedIds = new Set(track.clipIds);
		for (const clip of originals) {
			if (affectedClipIds && !affectedClipIds.has(clip.id)) {
				replacements.push(clip);
				continue;
			}
			if (clip.timelineStartFrame >= atFrame) {
				replacements.push(normalizeClipForProject(project, {
					...clip,
					timelineStartFrame: clip.timelineStartFrame + durationFrames,
					id: clip.id,
				}));
				continue;
			}
			if (clipEndFrame(clip) <= atFrame) {
				replacements.push(clip);
				continue;
			}
			const rightId = commandIdentity(splitClipIds, clip.id);
			if (!rightId) throw new TypeError(`A stable split clip ID is required for ${clip.id}.`);
			assertUnusedClipId(project, rightId);
			replacements.push(segmentOfClip(project, clip, clip.timelineStartFrame, atFrame, clip.timelineStartFrame, clip.id));
			let right = segmentOfClip(
				project,
				clip,
				atFrame,
				clipEndFrame(clip),
				atFrame + durationFrames,
				rightId,
				commandIdentity(videoEffectIds, rightId),
			);
			if (clip.avLinkId) {
				const rightAvLinkId = commandIdentity(splitAvLinkIds, clip.avLinkId);
				if (!rightAvLinkId) throw new TypeError(`A stable split A/V link ID is required for ${clip.avLinkId}.`);
				right = normalizeClipForProject(project, { ...right, avLinkId: rightAvLinkId, id: right.id });
			}
			replacements.push(right);
		}
		project.clips = project.clips.filter((clip) => !deletedIds.has(clip.id));
		project.clips.push(...replacements);
		track.clipIds = replacements
			.sort((left, right) => left.timelineStartFrame - right.timelineStartFrame
				|| compareCodeUnits(left.id, right.id))
			.map((clip) => clip.id);
	}
	return Object.freeze({ createClipboardDescriptor, preparePasteCommand, prepareCut, pasteClipboard });
}
