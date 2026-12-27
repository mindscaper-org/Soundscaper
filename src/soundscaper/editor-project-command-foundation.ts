/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	groupInheritedCommandChildren, prepareInheritedCommandDraft, shareableInheritedCommand, stripAudioFreezeRequirements,
	type SoundscaperInheritedCommandTransaction,
} from './editor-inherited-command-preparation.ts';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { reconcileAutoDuckControlRoutes } from './editor-auto-duck-routes.ts';
import { normalizeAutomationLaneV21, type AutomationLaneV21 } from '../common/editor/automation-lane-v21.ts';
import { applyCommandTreeWithAdmCleanup } from '../common/editor/commands/adm-removed-track-references.ts';
import {
	createAudioProductionRuntimeHandlers,
} from '../common/editor/commands/audio-production.ts';
import { snapshotInertEditorCommand } from '../common/editor/commands/editor-command-snapshot.ts';
import { createEditorCommandMutationTransaction } from '../common/editor/commands/mutation-transaction.ts';
import type { AudioEditorCommand } from '../common/editor/commands/protocol.ts';
import { pruneMissingProjectSelections } from '../common/editor/commands/shared-runtime.js';
import { effectParameterInventory } from '../common/editor/effect-parameter-descriptors.ts';
import { canonicalParameterAddressKey, type StripRef } from '../common/editor/parameter-address.ts';
import {
	PROJECT_SCHEMA_VERSION, SOUNDSCAPER_PROJECT_SCHEMA_FAMILY,
} from '../common/editor/project-schema-identity.ts';
import { reconcileFolderMixerGraphV21 } from '../common/editor/folder-mixer-graph-v21.ts';
import type {
	MixerEdgeV21,
	MixerGraphV21,
	MixerStripV21,
} from '../common/editor/mixer-graph-v21.ts';
import { normalizeMixerGraphV21 } from '../common/editor/mixer-graph-v21.ts';
import {
	projectForCommandConsumers,
} from '../common/editor/project-current-runtime.ts';
import { reconcileProjectOwnedFeatureRequirements } from '../common/editor/project-owned-feature-requirements.ts';
import { resolveTerminalChannelWidths } from '../common/editor/terminal-channel-widths.ts';
import type { SoundscaperProject } from './editor-project.ts';
import { assertSoundscaperFreezeNativeStateCurrent, updateSoundscaperFreezeNativeState } from './editor-audio-track-freeze-native-state.ts';
import { preserveAutomationLanesAfterInheritedCommand, preserveGlobalAutomationAfterReplacementBatch } from './editor-automation-edit-preservation.ts';
import { applySoundscaperMixerSurfaceCommand, retireMixerBusAutomation } from './editor-project-mixer-surface.ts';
import { restoreMissingTrackAssignments, restoreRemovedMixerGroupRoutes, restoreUnfedMixerOutputs } from './editor-folder-mixer-routing.ts';
import { restateSoundscaperMixerChannelMap, soundscaperMixerWidths } from './editor-mixer-channel-maps.ts';
import { reconcileSoundscaperProjectFeatureRequirements } from './editor-project-feature-requirements.ts';
import { validateSoundscaperProject } from './editor-project-validation.ts';

export interface SoundscaperProjectCommandOptions {
	readonly now?: Date | string;
	/** Where the playhead sits as this command runs, so undo can put it back. */
	readonly playheadFrame?: number;
	readonly microfadeNewClips?: boolean;
}
const PRODUCTION_HANDLERS = createAudioProductionRuntimeHandlers();

/** Snapshot the exhaustive shared protocol before it enters V21 history. */
export function snapshotSoundscaperProjectFoundationCommand(command: AudioEditorCommand): AudioEditorCommand {
	return snapshotInertEditorCommand(
		command,
		'Soundscaper command',
	) as AudioEditorCommand;
}
/**
 * Apply one baseline transaction. Shared editorial commands use the common
 * resolved-coordinate projection without changing schema or dropping product
 * authority; the complete V21 document is reconciled before publication.
 */
export function applySoundscaperProjectFoundationCommand(
	projectValue: SoundscaperProject | unknown,
	commandValue: AudioEditorCommand,
	options: SoundscaperProjectCommandOptions = {},
): SoundscaperProject {
	validateSoundscaperProject(projectValue);
	const command = snapshotSoundscaperProjectFoundationCommand(commandValue);
	return applyPreparedSoundscaperProjectFoundationCommand(projectValue as SoundscaperProject, command, options);
}

/** Execute an admitted document and an inert command from the product dispatcher. */
export function applyPreparedSoundscaperProjectFoundationCommand(
	project: SoundscaperProject,
	command: AudioEditorCommand,
	options: SoundscaperProjectCommandOptions,
): SoundscaperProject {
	const commandView = projectForCommandConsumers(project as unknown as Record<string, unknown>);
	const transaction: SoundscaperInheritedCommandTransaction = {
		...createEditorCommandMutationTransaction(project, commandView), baseProject: project, commandView,
	};
	const applied = applyCommandTreeWithAdmCleanup(project, command, options, transaction,
		applyCommandTree, command.type !== 'project/rename');
	const field = command.type === 'automation-lane/set' ? 'automationLanes' : 'mixer';
	const fieldChanged = applied[field] !== project[field]
		&& (field === 'automationLanes' || command.type.startsWith('mixer/') || command.type === 'mixer-graph/set')
		&& JSON.stringify(applied[field]) !== JSON.stringify(project[field]);
	if (applied === project || (!fieldChanged && applied.title === project.title && JSON.stringify(applied) === JSON.stringify(project))) return project;
	const draft = structuredClone(applied) as Record<string, unknown>;
	stampSoundscaperProjectEdit(draft, project.revision, options.now);
	// The completed command tree reconciles features before the revision stamp.
	draft.featureRequirements = applied.featureRequirements;
	validateSoundscaperProject(draft);
	transaction.assertPersistedResult(draft);
	return draft as SoundscaperProject;
}

function applyCommandTree(
	project: SoundscaperProject,
	command: AudioEditorCommand,
	options: SoundscaperProjectCommandOptions,
	transaction: SoundscaperInheritedCommandTransaction,
	validateResult: boolean,
): SoundscaperProject {
	if (command.type === 'batch') {
		if (shareableInheritedCommand(command)) return applyInheritedCommand(project, command, transaction, validateResult);
		let result = project;
		for (const child of groupInheritedCommandChildren(command.commands)) {
			result = applyCommandTree(result, child, options, transaction, false);
		}
		if (result === project) return project;
		return finalizeIntermediate(preserveGlobalAutomationAfterReplacementBatch(project, result, command), validateResult);
	}
	if (command.type === 'automation-lane/set' || command.type === 'mixer-graph/set'
		|| command.type === 'audio-freeze/install' || command.type === 'audio-freeze/remove'
		|| command.type === 'audio-freeze/commit') {
		const draft: Record<string, unknown> = command.type === 'automation-lane/set' || command.type === 'mixer-graph/set'
			? { ...project } : structuredClone(project) as unknown as Record<string, unknown>;
		if (command.type === 'automation-lane/set') {
			PRODUCTION_HANDLERS['automation-lane/set'](draft, command);
		} else if (command.type === 'mixer-graph/set') {
			PRODUCTION_HANDLERS['mixer-graph/set'](draft, command);
			draft.automationLanes = reconcileLanesAfterInheritedCommand(project.automationLanes, draft, true);
		} else if (command.type === 'audio-freeze/install') {
			PRODUCTION_HANDLERS['audio-freeze/install'](draft, command);
			updateSoundscaperFreezeNativeState(draft, command.trackId, 'install');
		} else if (command.type === 'audio-freeze/remove') {
			PRODUCTION_HANDLERS['audio-freeze/remove'](draft, command);
			updateSoundscaperFreezeNativeState(draft, command.trackId, 'clear');
		} else {
			assertSoundscaperFreezeNativeStateCurrent(draft, command.trackId);
			PRODUCTION_HANDLERS['audio-freeze/commit'](draft, command);
			updateSoundscaperFreezeNativeState(draft, command.trackId, 'clear');
			pruneMissingProjectSelections(draft);
			// Committing swaps the track's clips for the derived render, which is the one
			// inherited command that can move a track's resolved width. Restating the graph
			// first repairs any map left aimed at the pre-freeze width; the lane pass then
			// runs against the resulting edge set, because committing also removes the
			// track's rack sidechain edges and a lane can address an edge as well as an
			// effect.
			draft.mixer = reconcileGraphAfterInheritedCommand(
				project,
				dataRecord(draft.mixer, 'project.mixer'),
				draft,
			);
			draft.automationLanes = reconcileLanesAfterInheritedCommand(
				draft.automationLanes as readonly AutomationLaneV21[],
				draft,
			);
		}
		return finalizeIntermediate(draft, validateResult);
	}
	if (command.type.startsWith('mixer/')) {
		const mixer = applySoundscaperMixerSurfaceCommand(project, command as Extract<AudioEditorCommand, {
			readonly type: 'mixer/bus-add' | 'mixer/bus-update' | 'mixer/bus-remove' | 'mixer/route-update';
		}>);
		if (mixer === project.mixer) return project;
		const draft: Record<string, unknown> = { ...project, mixer };
		const lanes = command.type === 'mixer/bus-remove'
			? retireMixerBusAutomation(project.automationLanes, project.mixer, command.busId) : project.automationLanes;
		draft.automationLanes = reconcileLanesAfterInheritedCommand(lanes, draft);
		return finalizeIntermediate(draft, validateResult);
	}
	return applyInheritedCommand(project, command, transaction, validateResult);
}

function applyInheritedCommand(project: SoundscaperProject, command: AudioEditorCommand,
	transaction: SoundscaperInheritedCommandTransaction, validateResult: boolean): SoundscaperProject {
	const commanded = prepareInheritedCommandDraft(project, command, transaction);
	const elevated = elevateInheritedCommandResult(project, commanded, command, validateResult);
	const result = command.type === 'track/add' && command.productionDuplicate
		? duplicateTrackAutomation(project, elevated, command, validateResult)
		: elevated;
	return result;
}

/** Exact V21 authority with only inherited resolved-coordinate transients. */
export function soundscaperProjectForFoundationCommandConsumers(
	projectValue: SoundscaperProject | unknown,
): Record<string, unknown> {
	validateSoundscaperProject(projectValue);
	return projectForCommandConsumers(
		projectValue as SoundscaperProject & Record<string, unknown>,
	) as Record<string, unknown>;
}

function elevateInheritedCommandResult(
	previous: SoundscaperProject,
	commanded: Record<string, unknown>,
	command: AudioEditorCommand,
	validateResult: boolean,
): SoundscaperProject {
	commanded.schemaFamily = SOUNDSCAPER_PROJECT_SCHEMA_FAMILY;
	commanded.schemaVersion = PROJECT_SCHEMA_VERSION;
	const previousTrackById = new Map(recordArray(previous.tracks, 'previous project.tracks')
		.map((track) => [String(track.id), track]));
	const tracks = recordArray(commanded.tracks, 'project.tracks').map((track) => {
		const result = { ...track };
		if (result.type === 'audio') {
			delete result.envelope;
			const prior = previousTrackById.get(String(result.id));
			if (prior && Object.hasOwn(prior, 'audioFreeze')) {
				result.audioFreeze = structuredClone(prior.audioFreeze);
			}
		}
		return result;
	});
	commanded.tracks = tracks;
	const master = { ...dataRecord(commanded.master, 'project.master') };
	delete master.envelope;
	commanded.master = master;
	// An annotation addition may also select that annotation. Preserve the authored mixer order.
	const addsAnnotations = command.type === 'timeline-annotation/add' || (command.type === 'batch'
		&& command.commands.some(child => child.type === 'timeline-annotation/add')
		&& command.commands.every(child => child.type === 'timeline-annotation/add' || child.type === 'selection/set'));
	commanded.mixer = addsAnnotations ? previous.mixer : reconcileGraphAfterInheritedCommand(
		previous, dataRecord(commanded.mixer, 'project.mixer'), commanded, shareableInheritedCommand(command),
	);
	commanded.automationLanes = preserveAutomationLanesAfterInheritedCommand(
		previous,
		commanded,
		command,
		reconcileLanesAfterInheritedCommand(previous.automationLanes, commanded,
			command.type === 'effect/update' ? command : undefined),
	);
	return finalizeIntermediate(commanded, validateResult);
}

/** Folder-owned group ids whose folder the command removed. */
function retiredFolderIds(
	previousProject: SoundscaperProject,
	project: Record<string, unknown>,
): ReadonlySet<string> {
	const previousFolderIds = recordArray(
		(previousProject as unknown as Record<string, unknown>).trackFolders,
		'previous project.trackFolders',
	).map((folder) => String(folder.id));
	const folderIds = new Set(recordArray(project.trackFolders, 'project.trackFolders')
		.map((folder) => String(folder.id)));
	return new Set(previousFolderIds.filter((id) => !folderIds.has(id)));
}

function reconcileGraphAfterInheritedCommand(
	previousProject: SoundscaperProject,
	commandMixer: Record<string, unknown>,
	project: Record<string, unknown>,
	retainsTrackWidths = false,
): MixerGraphV21 {
	const previous = previousProject.mixer;
	const commandedStripById = new Map(
		[...recordArray(commandMixer.groups, 'command mixer.groups'),
			...recordArray(commandMixer.sends, 'command mixer.sends')]
			.map((strip) => [String(strip.id), strip]),
	);
	const updateStrip = (strip: MixerStripV21): MixerStripV21 => {
		const commanded = commandedStripById.get(strip.id);
		if (!commanded) return strip;
		return {
			...strip,
			name: String(commanded.name), color: String(commanded.color), gain: Number(commanded.gain),
			pan: Number(commanded.pan), mute: Boolean(commanded.mute), solo: Boolean(commanded.solo),
			collapsed: Boolean(commanded.collapsed), effectsActive: Boolean(commanded.effectsActive),
			effects: structuredClone(recordArray(commanded.effects, `command mixer strip ${strip.id}.effects`)),
		};
	};
	const audioTracks = recordArray(project.tracks, 'project.tracks')
		.filter((track) => track.type === 'audio');
	const audioTrackIds = new Set(audioTracks.map((track) => String(track.id)));
	const masterChannels = Number(project.masterChannels);
	const outputs = previous.outputs.map((output) => output.role === 'main'
		? { ...output, channelCount: masterChannels }
		: output);
	const trackWidths = resolveTerminalChannelWidths(project as never, masterChannels).tracks;
	const previousMasterChannels = Number(previousProject.masterChannels);
	const previousTrackWidths = retainsTrackWidths ? trackWidths : resolveTerminalChannelWidths(
		previousProject as never,
		previousMasterChannels,
	).tracks;
	// A group the removed folder owned goes with it. The graph is rebuilt from the
	// previous mixer because the inherited command projects a V17-shaped one that
	// cannot state V21 authority — but that also restored a bus the command had
	// just retired, and the folder reconciler then read it as an ordinary
	// user-authored group and kept the assignments pointing into it.
	const retiredFolderGroupIds = retiredFolderIds(previousProject, project);
	const groups = previous.groups
		.filter((strip) => !retiredFolderGroupIds.has(strip.id))
		.map(updateStrip);
	const sends = previous.sends.map(updateStrip);
	const cues = previous.cues.map(updateStrip);
	let tracksById: Map<string, Record<string, unknown>> | undefined;
	let effectsByTrack: Map<string, Set<string>> | undefined;
	let nodesById: Map<string, MixerStripV21> | undefined;
	let nodeEffects: Map<string, Set<string>> | undefined;
	let masterEffects: Set<string> | undefined;
	let lostTrackOutputs: Set<string> | undefined;
	const edgeIsLive = (edge: MixerEdgeV21): boolean => {
		if (edge.source.kind === 'track' && !audioTrackIds.has(edge.source.id)) {
			if (edge.enabled && edge.destination.kind === 'output') {
				(lostTrackOutputs ??= new Set()).add(edge.destination.id);
			}
			return false;
		}
		if (edge.source.kind === 'mixer-node' && retiredFolderGroupIds.has(edge.source.id)) return false;
		if (edge.destination.kind === 'mixer-node' && retiredFolderGroupIds.has(edge.destination.id)) return false;
		if (edge.destination.kind !== 'effect-sidechain') return true;
		const { strip, effectId } = edge.destination;
		if (strip.kind === 'track') {
			const rackIndex = effectsByTrack ??= new Map();
			let effects = rackIndex.get(strip.id);
			if (!effects) {
				tracksById ??= new Map(audioTracks.map(track => [String(track.id), track]));
				const owner = tracksById.get(strip.id);
				if (!owner) return false;
				effects = new Set(recordArray(owner.effects, `track ${strip.id}.effects`).map(effect => String(effect.id)));
				rackIndex.set(strip.id, effects);
			}
			return effects.has(effectId);
		}
		if (strip.kind === 'mixer-node') {
			const rackIndex = nodeEffects ??= new Map();
			let effects = rackIndex.get(strip.id);
			if (!effects) {
				nodesById ??= new Map([...groups, ...sends, ...cues].map(node => [node.id, node]));
				const owner = nodesById.get(strip.id);
				if (!owner) return false;
				effects = new Set(owner.effects.map(effect => String(effect.id)));
				rackIndex.set(strip.id, effects);
			}
			return effects.has(effectId);
		}
		masterEffects ??= new Set(recordArray(dataRecord(project.master, 'project.master').effects, 'project.master.effects')
			.map(effect => String(effect.id)));
		return masterEffects.has(effectId);
	};
	const priorWidths = soundscaperMixerWidths(previousMasterChannels, previousTrackWidths, previous);
	const nextWidths = soundscaperMixerWidths(masterChannels, trackWidths, { groups, sends, cues, outputs });
	const edges = previous.edges.filter(edgeIsLive).map(edge => restateSoundscaperMixerChannelMap(edge, priorWidths, nextWidths));
	restoreMissingTrackAssignments(edges, audioTrackIds, trackWidths, masterChannels);
	const vcas = previous.vcas.map((vca) => ({
		...vca,
		members: vca.members.filter((member) => member.kind !== 'track' || audioTrackIds.has(member.id)),
	}));
	const folderGraph = reconcileFolderMixerGraphV21(project as never, normalizeMixerGraphV21({
		...previous, groups, sends, cues, vcas, outputs, edges,
	}));
	const repaired = restoreRemovedMixerGroupRoutes(previous, folderGraph, trackWidths, masterChannels);
	const complete = lostTrackOutputs ? restoreUnfedMixerOutputs(repaired, lostTrackOutputs, masterChannels) : repaired;
	return reconcileAutoDuckControlRoutes(previousProject, project, complete, trackWidths, audioTrackIds);
}

function reconcileLanesAfterInheritedCommand(
	lanes: readonly AutomationLaneV21[],
	project: Record<string, unknown>,
	changedEffect?: Extract<AudioEditorCommand, { readonly type: 'effect/update' }> | true,
): readonly AutomationLaneV21[] {
	if (lanes.length === 0) return lanes;
	let graph: MixerGraphV21 | undefined;
	let edgeIds: ReadonlySet<string> | undefined;
	let tracks: ReadonlyMap<string, Record<string, unknown>> | undefined;
	let nodes: ReadonlyMap<string, MixerStripV21> | undefined;
	const mixer = () => graph ??= normalizeMixerGraphV21(project.mixer);
	const stripOwner = (strip: StripRef) => {
		if (strip.kind === 'master') return dataRecord(project.master, 'project.master');
		if (strip.kind === 'track') {
			tracks ??= new Map(recordArray(project.tracks, 'project.tracks').map((track) => [String(track.id), track]));
			return tracks.get(strip.id);
		}
		if (!nodes) {
			const { groups, sends, cues } = mixer();
			nodes = new Map([...groups, ...sends, ...cues].map((node) => [node.id, node]));
		}
		return nodes.get(strip.id);
	};
	const effectRacks = new Map<object, Map<unknown, Readonly<Record<string, unknown>>>>();
	const automatedParameters = new Map<Readonly<Record<string, unknown>>, ReadonlySet<string>>();
	return lanes.filter((lane) => {
		if (lane.address.kind === 'edge') {
			edgeIds ??= new Set(mixer().edges.map(({ id }) => id));
			return edgeIds.has(lane.address.edgeId);
		}
		const strip = lane.address.strip;
		const owner = stripOwner(strip);
		if (!owner) return false;
		if (lane.address.kind !== 'effect') return true;
		const effectId = lane.address.effectId;
		let effects = effectRacks.get(owner);
		if (!effects) {
			effects = new Map();
			for (const candidate of recordArray(owner.effects, `automation owner ${lane.id}.effects`)) {
				const { id } = candidate;
				if (!effects.has(id)) effects.set(id, candidate);
			}
			effectRacks.set(owner, effects);
		}
		const effect = effects.get(effectId);
		if (!effect) return false;
		const changed = changedEffect === true ? strip.kind === 'mixer-node'
			: changedEffect?.effectId === effectId && effectUpdateTargetsStrip(changedEffect, strip);
		if (!changed) return true;
		let keys = automatedParameters.get(effect);
		if (!keys) {
			const { descriptors } = effectParameterInventory(strip, effect, { sampleRate: Number(project.sampleRate) });
			keys = new Set(descriptors.filter(descriptor => descriptor.automatable).map(descriptor => descriptor.id));
			automatedParameters.set(effect, keys);
		}
		return keys.has(canonicalParameterAddressKey(lane.address));
	});
}

function effectUpdateTargetsStrip(
	command: Extract<AudioEditorCommand, { readonly type: 'effect/update' }>,
	strip: StripRef,
): boolean {
	switch (command.scope) {
		case 'clip': return false;
		case 'master': return strip.kind === 'master';
		case 'track': return strip.kind === 'track' && strip.id === command.trackId;
		case 'group':
		case 'send': return strip.kind === 'mixer-node' && strip.id === (command.busId || command.trackId);
	}
}

function duplicateTrackAutomation(
	previous: SoundscaperProject,
	project: SoundscaperProject,
	command: Extract<AudioEditorCommand, { readonly type: 'track/add' }>,
	validateResult: boolean,
): SoundscaperProject {
	const duplicate = productionDuplicate(command.productionDuplicate);
	const targetTrackId = stableCommandId(dataRecord(command.track, 'duplicated track').id, 'duplicated track ID');
	if (targetTrackId === duplicate.sourceTrackId
		|| !previous.tracks.some(({ id }) => id === duplicate.sourceTrackId)
		|| previous.tracks.some(({ id }) => id === targetTrackId)) {
		throw new RangeError('Track duplication identities do not describe one new track.');
	}
	const effectIdBySource = new Map(duplicate.effectIds.map(({ sourceId, targetId }) => [sourceId, targetId]));
	const copies = previous.automationLanes.flatMap((lane): readonly AutomationLaneV21[] => {
		const address = lane.address;
		if ((address.kind !== 'strip' && address.kind !== 'effect')
			|| address.strip.kind !== 'track'
			|| address.strip.id !== duplicate.sourceTrackId) return [];
		if (address.kind === 'effect' && !effectIdBySource.has(address.effectId)) return [];
		const mappedAddress = address.kind === 'strip'
			? { ...address, strip: { kind: 'track' as const, id: targetTrackId } }
			: {
				...address,
				strip: { kind: 'track' as const, id: targetTrackId },
				effectId: effectIdBySource.get(address.effectId)!,
			};
		return [normalizeAutomationLaneV21({
			...structuredClone(lane),
			id: duplicateIdentity('lane', lane.id, targetTrackId),
			address: mappedAddress,
			points: lane.points.map((point) => ({
				...structuredClone(point),
				id: duplicateIdentity('point', `${lane.id}\u0000${point.id}`, targetTrackId),
			})),
		})];
	});
	if (copies.length === 0) return project;
	const draft = structuredClone(project) as unknown as Record<string, unknown>;
	draft.automationLanes = [...project.automationLanes, ...copies];
	return finalizeIntermediate(draft, validateResult);
}

function productionDuplicate(value: unknown): Readonly<{
	readonly sourceTrackId: string;
	readonly effectIds: readonly Readonly<{ readonly sourceId: string; readonly targetId: string }>[];
}> {
	const record = dataRecord(value, 'production track duplication');
	if (Reflect.ownKeys(record).some((key) => key !== 'sourceTrackId' && key !== 'effectIds')) {
		throw new TypeError('Production track duplication contains an unsupported field.');
	}
	const sourceTrackId = stableCommandId(record.sourceTrackId, 'production duplicate source track');
	if (!Array.isArray(record.effectIds)) throw new TypeError('Production duplicate effectIds must be an array.');
	const sourceIds = new Set<string>();
	const targetIds = new Set<string>();
	const effectIds = record.effectIds.map((value, index) => {
		const entry = dataRecord(value, `production duplicate effectIds[${String(index)}]`);
		if (Reflect.ownKeys(entry).some((key) => key !== 'sourceId' && key !== 'targetId')) {
			throw new TypeError('Production duplicate effect mapping contains an unsupported field.');
		}
		const sourceId = stableCommandId(entry.sourceId, 'production duplicate source effect');
		const targetId = stableCommandId(entry.targetId, 'production duplicate target effect');
		if (sourceIds.has(sourceId) || targetIds.has(targetId)) {
			throw new RangeError('Production duplicate effect mappings must be one-to-one.');
		}
		sourceIds.add(sourceId);
		targetIds.add(targetId);
		return Object.freeze({ sourceId, targetId });
	});
	return Object.freeze({ sourceTrackId, effectIds: Object.freeze(effectIds) });
}

const DUPLICATE_ID_ENCODER = new TextEncoder();

function duplicateIdentity(kind: 'lane' | 'point', sourceId: string, targetTrackId: string): string {
	return `${kind}-${bytesToHex(sha256(DUPLICATE_ID_ENCODER.encode(
		`soundscaper-v1-track-duplicate\u0000${sourceId}\u0000${targetTrackId}`,
	)))}`;
}

function finalizeIntermediate(
	value: Record<string, unknown>,
	validateResult = true,
): SoundscaperProject {
	stripAudioFreezeRequirements(value);
	value.featureRequirements = reconcileProjectOwnedFeatureRequirements(
		value,
		value.featureRequirements as never,
	);
	value.featureRequirements = reconcileSoundscaperProjectFeatureRequirements(
		value,
		value.featureRequirements as never,
	);
	if (validateResult) validateSoundscaperProject(value);
	return value as SoundscaperProject;
}

export function stampSoundscaperProjectEdit(draft: Record<string, unknown>, previousRevision: number, now?: Date | string): void {
	const revision = Number(previousRevision) + 1;
	if (!Number.isSafeInteger(revision)) throw new RangeError('Soundscaper project revision overflowed.');
	const date = now instanceof Date ? now : new Date(now ?? Date.now());
	if (Number.isNaN(date.getTime())) throw new TypeError('A valid V21 command timestamp is required.');
	draft.revision = revision;
	draft.updatedAt = date.toISOString();
}

function recordArray(value: unknown, name: string): Record<string, unknown>[] {
	if (!Array.isArray(value)) throw new TypeError(`${name} must be an array.`);
	return value.map((candidate, index) => dataRecord(candidate, `${name}[${String(index)}]`));
}

function dataRecord(value: unknown, name: string): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new TypeError(`${name} must be an object.`);
	}
	return value as Record<string, unknown>;
}

function stableCommandId(value: unknown, name: string): string {
	if (typeof value !== 'string' || value.length === 0) throw new TypeError(`${name} must be nonempty.`);
	return value;
}
