/* SPDX-License-Identifier: AGPL-3.0-only */

import { createMasteringSequenceRuntimeHandlers } from '../common/editor/commands/mastering-sequence-runtime.ts';
import { preserveLegacySoundscaperFreezeNativeState } from './editor-audio-track-freeze-native-state.ts';
import { hasTrackPlaylistCommand, applyTrackPlaylistCommandDraft } from './editor-track-playlist-commands.ts';
import { applySessionSnapshotCommand } from '../common/editor/commands/session-snapshot-runtime.ts';
import { sameProjectSnapshot } from '../common/editor/storage/project-snapshot-equality.ts';
import { SESSION_SNAPSHOT_COMMAND_TYPES, type SessionSnapshotCommand } from '../common/editor/commands/session-snapshot.ts';
import {
	applyAssistanceAssetUpsertCommandV1,
	hasAssistanceAssetUpsertCommandTypeV1,
	snapshotAssistanceAssetUpsertCommandV1,
	type AssistanceAssetUpsertCommandV1,
} from '../common/editor/assistance/assistance-asset-command-v1.ts';
import { snapshotInertEditorCommand } from '../common/editor/commands/editor-command-snapshot.ts';
import { withSoundscaperDefaultMicrofades } from './editor-project-default-microfades.ts';
import type { AudioEditorCommand } from '../common/editor/commands/protocol.ts';
import { projectForCommandConsumers } from '../common/editor/project-current-runtime.ts';
import { normalizeProjectCommandTitle, pruneMissingProjectSelections } from '../common/editor/commands/shared-runtime.js';
import { reconcileProjectOwnedFeatureRequirements } from '../common/editor/project-owned-feature-requirements.ts';
import {
	normalizeNativePluginEffect,
	type NativePluginRackEffect,
} from '../common/editor/native-plugin-effect.ts';
import {
	SOUNDSCAPER_NATIVE_PLUGIN_FEATURE_PREFIX,
	SOUNDSCAPER_NATIVE_PLUGIN_REQUIREMENT_PREFIX,
} from './editor-native-plugin-playback.ts';
import {
	applyPreparedSoundscaperProjectFoundationCommand,
	applySoundscaperProjectFoundationCommand,
	stampSoundscaperProjectEdit,
	type SoundscaperProjectCommandOptions as SoundscaperProjectFoundationCommandOptions,
} from './editor-project-command-foundation.ts';
import { shareableInheritedCommand } from './editor-inherited-command-preparation.ts';
import { normalizeSoundscaperNativePluginStates } from './editor-native-plugin-state.ts';
import { reconcileSoundscaperProjectFeatureRequirements } from './editor-project-feature-requirements.ts';
import {
	validateSoundscaperProject,
	type SoundscaperProject,
} from './editor-project-validation.ts';

export type SoundscaperProjectCommandOptions = SoundscaperProjectFoundationCommandOptions;
type SoundscaperNativePluginStateMutationCommand =
	| Readonly<{ readonly type: 'native-plugin-state/upsert'; readonly state: unknown }>
	| Readonly<{ readonly type: 'native-plugin-state/remove'; readonly instanceId: string }>;
export type SoundscaperNativePluginBindingCommand = Readonly<{
	readonly type: 'native-plugin/bind';
	readonly operation: 'author' | 'restore';
	readonly trackId: string;
	readonly effect: unknown;
	readonly state: unknown;
}>;
export type SoundscaperNativePluginStateCommand =
	| SoundscaperNativePluginStateMutationCommand
	| SoundscaperNativePluginBindingCommand;
export type SoundscaperProjectCommand =
	| AudioEditorCommand
	| SoundscaperNativePluginStateCommand
	| AssistanceAssetUpsertCommandV1;

const MASTERING_HANDLERS = createMasteringSequenceRuntimeHandlers();

export function snapshotSoundscaperProjectCommand(value: unknown): SoundscaperProjectCommand {
	const command = snapshotInertEditorCommand(value, 'Soundscaper command');
	if (hasAssistanceAssetUpsertCommandTypeV1(command)) {
		return snapshotAssistanceAssetUpsertCommandV1(command);
	}
	return snapshotNativePluginStateCommand(command)
		?? command;
}

export function applySoundscaperProjectCommand(
	projectValue: SoundscaperProject | unknown,
	commandValue: SoundscaperProjectCommand,
	options: SoundscaperProjectCommandOptions = {},
): SoundscaperProject {
	validateSoundscaperProject(projectValue);
	const project = projectValue as SoundscaperProject;
	return applyAdmittedSoundscaperProjectCommand(project, snapshotSoundscaperProjectCommand(commandValue), options);
}

/** Dispatch a document and command already admitted by the caller. */
export function applyAdmittedSoundscaperProjectCommand(
	project: SoundscaperProject, command: SoundscaperProjectCommand, options: SoundscaperProjectCommandOptions,
): SoundscaperProject {
	if (command.type === 'project/rename') return applyAdmittedSoundscaperProjectRename(project, command, options);
	if (command.type === 'batch' && needsOrderedProductBatch(command)) {
		let current = project;
		for (const child of command.commands) {
			const next = applySoundscaperProjectCommand(current, child, options);
			// Pending children see the edits with the enclosing transaction's base identity.
			if (next !== current) current = { ...next, revision: project.revision, updatedAt: project.updatedAt };
		}
		// A later child can restore the opening document. Only publish a net edit.
		return sameProjectSnapshot(current, project) ? project : finalize(current, project, options);
	}
	if (command.type !== 'batch' && hasTrackPlaylistCommand(command)) {
		const draft = applyTrackPlaylistCommandDraft(project, command);
		return draft ? finalize(draft, project, options) : project;
	}
	if (SESSION_SNAPSHOT_COMMAND_TYPES.some(type => type === command.type)) {
		const renaming = command.type === 'project/snapshot-rename';
		const metadataOnly = renaming || command.type === 'project/snapshot-remove';
		const draft = metadataOnly ? { ...project, metadata: { ...project.metadata } } : structuredClone(project);
		applySessionSnapshotCommand(draft, command as SessionSnapshotCommand);
		if (command.type === 'project/snapshot-restore' && sameProjectSnapshot(draft, project)) return project;
		if (renaming && sameProjectSnapshot(draft.metadata, project.metadata)) return project;
		return finalize(metadataOnly ? structuredClone(draft) : draft, project, options);
	}
	if (hasAssistanceAssetUpsertCommandTypeV1(command)) {
		return applyAssistanceCommand(project, command, options);
	}
	if (command.type === 'native-plugin/bind') {
		return applyNativePluginBindingCommand(project, command, options);
	}
	if (commandTouchesNativePluginStates(command)) return applyNativePluginStateCommand(project, command, options);
	if (commandTouchesMasteringSequences(command)) {
		return applyMasteringSequenceCommand(project, command, options);
	}
	return applyInheritedCommand(project, command, options);
}

/** Apply a title edit after admitting the document and scalar command. */
function applyAdmittedSoundscaperProjectRename(
	project: SoundscaperProject,
	command: Extract<AudioEditorCommand, { type: 'project/rename' }>,
	options: SoundscaperProjectCommandOptions,
): SoundscaperProject {
	const title = normalizeProjectCommandTitle(command.title);
	if (title === project.title) return applyInheritedCommand(project, command, options);
	const draft = structuredClone(project) as unknown as Record<string, unknown>;
	draft.title = title;
	pruneMissingProjectSelections(draft);
	stampSoundscaperProjectEdit(draft, project.revision, options.now);
	validateSoundscaperProject(draft);
	return draft as SoundscaperProject;
}

function needsOrderedProductBatch(command: Extract<AudioEditorCommand, { type: 'batch' }>): boolean {
	return command.commands.some(containsSnapshotCommand) || hasTrackPlaylistCommand(command)
		|| commandTouchesMasteringSequences(command) && !onlyMasteringCommands(command);
}

function containsSnapshotCommand(command: AudioEditorCommand): boolean {
	return SESSION_SNAPSHOT_COMMAND_TYPES.some(type => type === command.type)
		|| command.type === 'batch' && command.commands.some(containsSnapshotCommand);
}

function commandTouchesNativePluginStates(
	command: AudioEditorCommand | SoundscaperNativePluginStateCommand,
): command is SoundscaperNativePluginStateMutationCommand {
	if (command.type.startsWith('native-plugin-state/')) return true;
	return false;
}

function applyNativePluginStateCommand(
	project: SoundscaperProject,
	command: SoundscaperNativePluginStateMutationCommand,
	options: SoundscaperProjectCommandOptions,
): SoundscaperProject {
	const mutation = nextNativePluginStateMutation(project.nativePluginStates, command);
	if (JSON.stringify(project.nativePluginStates) === JSON.stringify(mutation.states)) return project;
	const draft = structuredClone(project) as unknown as Record<string, unknown>;
	applyNativePluginStateTree(draft, project, mutation);
	return finalize(draft, project, options);
}

function nextNativePluginStateMutation(value: unknown, command: SoundscaperNativePluginStateMutationCommand) {
	const values = normalizeSoundscaperNativePluginStates(value);
	if (command.type === 'native-plugin-state/upsert') {
		const state = nativePluginState(command.state);
		const exists = values.some(entry => entry.instanceId === state.instanceId);
		const states = normalizeSoundscaperNativePluginStates(exists
			? values.map(entry => entry.instanceId === state.instanceId ? state : entry) : [...values, state]);
		return { states, instanceId: state.instanceId };
	}
	const states = normalizeSoundscaperNativePluginStates(values.filter(entry => entry.instanceId !== command.instanceId));
	return { states, instanceId: command.instanceId };
}

function applyNativePluginStateTree(
	draft: Record<string, unknown>,
	previous: SoundscaperProject,
	{ states, instanceId }: ReturnType<typeof nextNativePluginStateMutation>,
): void {
	draft.nativePluginStates = states;
	preserveLegacySoundscaperFreezeNativeState(draft, previous, instanceId);
}

function snapshotNativePluginStateCommand(
	value: AudioEditorCommand | SoundscaperNativePluginStateCommand,
): SoundscaperNativePluginStateCommand | null {
	if (value?.type === 'native-plugin/bind') {
		const operation = value.operation;
		if (operation !== 'author' && operation !== 'restore') {
			throw new TypeError('A native plug-in binding operation must be author or restore.');
		}
		if (typeof value.trackId !== 'string' || !value.trackId) {
			throw new TypeError('A native plug-in binding track ID is required.');
		}
		return Object.freeze({
			type: value.type,
			operation,
			trackId: value.trackId,
			effect: normalizeNativePluginEffect(value.effect),
			state: nativePluginState(value.state),
		});
	}
	if (value?.type === 'native-plugin-state/upsert') {
		return Object.freeze({ type: value.type, state: structuredClone(value.state) });
	}
	if (value?.type === 'native-plugin-state/remove') {
		if (typeof value.instanceId !== 'string' || !value.instanceId) {
			throw new TypeError('A native plug-in instance ID is required.');
		}
		return Object.freeze({ type: value.type, instanceId: value.instanceId });
	}
	return null;
}

/**
 * Applies the two document mutations through one detached inherited result.
 * The inherited pass owns the sole revision increment; state is reconciled on
 * that result before publication, so an exception can never expose half a bind.
 */
function applyNativePluginBindingCommand(
	project: SoundscaperProject,
	command: SoundscaperNativePluginBindingCommand,
	options: SoundscaperProjectCommandOptions,
): SoundscaperProject {
	const effect = normalizeNativePluginEffect(command.effect);
	const state = nativePluginState(command.state);
	assertNativePluginBinding(effect, state);
	if (command.operation === 'restore') {
		assertRestoredEffectIdentity(project, command.trackId, effect);
	} else if (indexNativePluginRack(project).instances.has(effect.params.instanceId)) {
		throw new RangeError('This native plug-in instance is already bound to a rack slot.');
	}
	const rackCommand = command.operation === 'author'
		? {
			type: 'effect/add', scope: 'track', trackId: command.trackId,
			effect,
		}
		: {
			type: 'effect/update', scope: 'track', trackId: command.trackId,
			effectId: effect.id,
			changes: {
				enabled: effect.enabled,
				bypassed: effect.bypassed,
				params: effect.params,
				context: effect.context,
			},
		};
	const applied = applySoundscaperProjectFoundationCommand(
		project,
		rackCommand as AudioEditorCommand,
		options,
	);
	const mutation = nextNativePluginStateMutation(applied.nativePluginStates, { type: 'native-plugin-state/upsert', state });
	if (applied === project && JSON.stringify(project.nativePluginStates) === JSON.stringify(mutation.states)) return project;
	// A changed rack edit already owns a detached document. A state-only edit still needs its own draft.
	const draft = (applied === project ? structuredClone(project) : applied) as unknown as Record<string, unknown>;
	applyNativePluginStateTree(draft, project, mutation);
	if (applied === project) return finalize(draft, project, options);
	draft.featureRequirements = reconcileProjectOwnedFeatureRequirements(
		draft,
		draft.featureRequirements as never,
	);
	draft.featureRequirements = reconcileSoundscaperProjectFeatureRequirements(
		draft,
		draft.featureRequirements as never,
	);
	validateSoundscaperProject(draft);
	return draft as unknown as SoundscaperProject;
}

function nativePluginState(value: unknown) {
	const state = normalizeSoundscaperNativePluginStates([value])[0];
	if (!state) throw new TypeError('A native plug-in project state is required.');
	return state;
}

function assertNativePluginBinding(
	effect: NativePluginRackEffect,
	state: ReturnType<typeof nativePluginState>,
): void {
	if (effect.params.instanceId !== state.instanceId
		|| effect.context.format !== state.format
		|| effect.context.stablePluginId !== state.stablePluginId
		|| effect.context.binarySha256 !== state.binarySha256) {
		throw new TypeError('The native plug-in rack slot and project state must share one exact identity.');
	}
	if (effect.enabled !== state.enabled
		|| effect.bypassed !== state.bypassed
		|| effect.params.latencyFrames !== state.latencySamples) {
		throw new TypeError('The native plug-in rack slot and project state must share one exact runtime projection.');
	}
}

function assertRestoredEffectIdentity(
	project: SoundscaperProject,
	trackId: string,
	effect: NativePluginRackEffect,
): void {
	const track = project.tracks.find((candidate) => candidate.id === trackId);
	if (!track || track.type !== 'audio') throw new ReferenceError(`Unknown audio track: ${trackId}.`);
	const currentValue = track.effects.find((candidate) => candidate.id === effect.id);
	if (!currentValue) throw new ReferenceError(`Unknown effect: ${effect.id}.`);
	const current = normalizeNativePluginEffect(currentValue);
	if (!sameNativePluginRackIdentity(current, effect)) {
		throw new TypeError('A restored native plug-in rack binding changed identity.');
	}
}

function sameNativePluginRackIdentity(first: NativePluginRackEffect, second: NativePluginRackEffect): boolean {
	return first.params.instanceId === second.params.instanceId
		&& first.context.format === second.context.format
		&& first.context.stablePluginId === second.context.stablePluginId
		&& first.context.binarySha256 === second.context.binarySha256;
}

/** The shared command projection consumers read, gated on exact baseline authority. */
export function soundscaperProjectForCommandConsumers(projectValue: unknown) {
	if (!validateSoundscaperProject(projectValue)) throw new TypeError('Invalid Soundscaper project.');
	return projectForCommandConsumers(projectValue);
}

function commandTouchesMasteringSequences(command: AudioEditorCommand): boolean {
	if (command.type.startsWith('mastering-sequence/')) return true;
	return command.type === 'batch' && command.commands.some(commandTouchesMasteringSequences);
}

function onlyMasteringCommands(command: AudioEditorCommand): boolean {
	return command.type === 'batch' ? command.commands.every(onlyMasteringCommands) : command.type.startsWith('mastering-sequence/');
}

function applyMasteringSequenceCommand(
	project: SoundscaperProject,
	command: AudioEditorCommand,
	options: SoundscaperProjectCommandOptions,
): SoundscaperProject {
	// The mastering handlers replace the sequence collection and leave its input records intact.
	const draft = { ...project } as Record<string, unknown>;
	applyMasteringSequenceTree(draft, command);
	if (sameProjectSnapshot(draft.masteringSequences, project.masteringSequences)) return project;
	return finalize(structuredClone(draft), project, options);
}

function applyMasteringSequenceTree(draft: Record<string, unknown>, command: AudioEditorCommand): void {
	if (command.type === 'batch') {
		for (const child of command.commands) applyMasteringSequenceTree(draft, child);
		return;
	}
	const handler = MASTERING_HANDLERS[command.type as keyof typeof MASTERING_HANDLERS];
	if (typeof handler !== 'function') {
		throw new RangeError(`Unknown mastering-sequence command ${command.type}.`);
	}
	handler(draft as never, command as never);
}

function applyInheritedCommand(
	project: SoundscaperProject,
	command: AudioEditorCommand,
	options: SoundscaperProjectCommandOptions,
): SoundscaperProject {
	const inherited = applyPreparedSoundscaperProjectFoundationCommand(project, command, options);
	if (inherited === project) return project;
	// Edits that can share a draft leave every clip's source edges intact.
	if (shareableInheritedCommand(command)) {
		assertNoNewSidechainsIntoFrozenRacks(project, inherited);
		return inherited;
	}
	const applied = options.microfadeNewClips === true
		? withSoundscaperDefaultMicrofades(project, inherited) : inherited;
	const after = indexNativePluginRack(applied);
	const hasNativeState = applied.nativePluginStates.length > 0;
	const before = after.slots.size > 0 || hasNativeState ? indexNativePluginRack(project) : null;
	if (before) assertNativePluginRackBindingsPreserved(before.slots, after.slots);
	assertNoNewSidechainsIntoFrozenRacks(project, applied);
	if (!before || !hasNativeState) return applied;
	const retainedStates = applied.nativePluginStates.flatMap((state) => {
		const prior = before.instances.get(state.instanceId);
		const current = after.instances.get(state.instanceId);
		if (!prior) return [state];
		if (!current) return [];
		if (prior.bypassed === current.bypassed || (!current.bypassed && !state.enabled)) return [state];
		return [{ ...state, bypassed: current.bypassed, continuity: current.bypassed ? 'bypass' as const : 'live' as const }];
	});
	if (retainedStates.length === applied.nativePluginStates.length
		&& retainedStates.every((state, index) => state === applied.nativePluginStates[index])) return applied;
	const draft = structuredClone(applied) as unknown as Record<string, unknown>;
	draft.nativePluginStates = normalizeSoundscaperNativePluginStates(retainedStates);
	stripNativePluginRequirements(draft);
	draft.featureRequirements = reconcileProjectOwnedFeatureRequirements(
		draft,
		draft.featureRequirements as never,
	);
	draft.featureRequirements = reconcileSoundscaperProjectFeatureRequirements(
		draft,
		draft.featureRequirements as never,
	);
	validateSoundscaperProject(draft);
	return draft as unknown as SoundscaperProject;
}

function assertNoNewSidechainsIntoFrozenRacks(
	previous: SoundscaperProject,
	next: SoundscaperProject,
): void {
	const frozenTrackIds = new Set(next.tracks
		.filter((track) => track.type === 'audio' && track.audioFreeze !== undefined)
		.map(({ id }) => id));
	if (frozenTrackIds.size === 0) return;
	let previousEdges: Map<string, SoundscaperProject['mixer']['edges'][number]> | undefined;
	for (const edge of next.mixer.edges) {
		if (!edge.enabled || edge.destination.kind !== 'effect-sidechain') continue;
		const strip = edge.destination.strip;
		if (strip.kind !== 'track' || !frozenTrackIds.has(strip.id)) continue;
		const prior = (previousEdges ??= new Map(previous.mixer.edges.map(edge => [edge.id, edge]))).get(edge.id);
		if (JSON.stringify(prior) !== JSON.stringify(edge)) {
			throw new RangeError(`Cannot route a sidechain into frozen track ${strip.id}.`);
		}
	}
}

function assertNativePluginRackBindingsPreserved(
	previous: ReadonlyMap<string, NativePluginRackEffect>,
	next: ReadonlyMap<string, NativePluginRackEffect>,
): void {
	for (const [slot, effect] of next) {
		const prior = previous.get(slot);
		if (!prior || !sameNativePluginRackIdentity(prior, effect)) {
			throw new RangeError('A native plug-in rack slot requires the atomic native plug-in binding command.');
		}
	}
}

function indexNativePluginRack(project: SoundscaperProject) {
	const slots = new Map<string, NativePluginRackEffect>();
	const instances = new Map<string, NativePluginRackEffect>();
	const collect = (scope: string, ownerValue: unknown): void => {
		if (!ownerValue || typeof ownerValue !== 'object' || Array.isArray(ownerValue)) return;
		const owner = ownerValue as Readonly<Record<string, unknown>>;
		if (!Array.isArray(owner.effects)) return;
		for (const effectValue of owner.effects) {
			if (!effectValue || typeof effectValue !== 'object' || Array.isArray(effectValue)) continue;
			const effect = effectValue as Readonly<Record<string, unknown>>;
			if (effect.type !== 'native-plugin') continue;
			const projection = normalizeNativePluginEffect(effect);
			slots.set(JSON.stringify([scope, owner.id ?? null, projection.id]), projection);
			instances.set(projection.params.instanceId, projection);
		}
	};
	for (const track of project.tracks) collect('track', track);
	collect('master', project.master);
	for (const [kind, owners] of [
		['group', project.mixer.groups],
		['send', project.mixer.sends],
		['cue', project.mixer.cues],
	] as const) for (const owner of owners) collect(kind, owner);
	return { slots, instances };
}

function applyAssistanceCommand(
	project: SoundscaperProject,
	command: AssistanceAssetUpsertCommandV1,
	options: SoundscaperProjectCommandOptions,
): SoundscaperProject {
	const assistanceAssets = applyAssistanceAssetUpsertCommandV1(project.assistanceAssets, command);
	if (command.commands.length > 0) {
		const childCommand: AudioEditorCommand = command.commands.length === 1
			? command.commands[0]!
			: { type: 'batch', commands: command.commands };
		const applied = applyInheritedCommand(project, childCommand, options);
		if (applied !== project) {
			// The inherited command already detached the changed document from the input.
			const draft: Record<string, unknown> = { ...applied, assistanceAssets };
			draft.featureRequirements = reconcileProjectOwnedFeatureRequirements(
				draft,
				draft.featureRequirements as never,
			);
			draft.featureRequirements = reconcileSoundscaperProjectFeatureRequirements(
				draft,
				draft.featureRequirements as never,
			);
			validateSoundscaperProject(draft);
			return draft as unknown as SoundscaperProject;
		}
	}
	const draft = structuredClone(project) as unknown as Record<string, unknown>;
	draft.assistanceAssets = assistanceAssets;
	if (JSON.stringify(draft) === JSON.stringify(project)) return project;
	return finalize(draft, project, options);
}

function finalize(
	draft: Record<string, unknown>,
	project: SoundscaperProject,
	options: SoundscaperProjectCommandOptions,
): SoundscaperProject {
	const revision = Number(project.revision) + 1;
	if (!Number.isSafeInteger(revision)) {
		throw new RangeError('Soundscaper project revision overflowed.');
	}
	draft.revision = revision;
	draft.updatedAt = timestamp(options.now);
	stripNativePluginRequirements(draft);
	draft.featureRequirements = reconcileProjectOwnedFeatureRequirements(
		draft,
		draft.featureRequirements as never,
	);
	draft.featureRequirements = reconcileSoundscaperProjectFeatureRequirements(
		draft,
		draft.featureRequirements as never,
	);
	validateSoundscaperProject(draft);
	return draft as unknown as SoundscaperProject;
}

function stripNativePluginRequirements(draft: Record<string, unknown>): void {
	const manifest = draft.featureRequirements as SoundscaperProject['featureRequirements'];
	draft.featureRequirements = {
		...manifest,
		requirements: manifest.requirements.filter(({ id, featureId }) => (
			!id.startsWith(SOUNDSCAPER_NATIVE_PLUGIN_REQUIREMENT_PREFIX)
			&& !featureId.startsWith(SOUNDSCAPER_NATIVE_PLUGIN_FEATURE_PREFIX)
		)),
	};
}

function timestamp(now: Date | string | undefined): string {
	if (typeof now === 'string') return new Date(now).toISOString();
	return (now ?? new Date()).toISOString();
}
