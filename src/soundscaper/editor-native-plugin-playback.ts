/* SPDX-License-Identifier: AGPL-3.0-only */

import type { ProjectFeatureRequirementsReport } from '../common/editor/project-feature-requirement-types.ts'
import { nativePluginOfflineInstanceIds } from '../common/editor/engine/native-plugin-offline-admission.ts'
import { nativePluginRuntimeAvailable } from '../common/editor/native-plugin-realtime-node.js'
import { inactiveNativeClipBindings } from './editor-native-clip-bindings.ts'
import type { SoundscaperNativePluginState } from './editor-native-plugin-state.ts'
import {
	nativeStates, SOUNDSCAPER_NATIVE_PLUGIN_FEATURE_PREFIX,
	soundscaperNativePluginFeatureId, soundscaperNativePluginRequirementId,
} from './editor-native-plugin-requirements.ts'

type DataRecord = Readonly<Record<string, unknown>>

export function nativePluginCapabilitySets(
	project: DataRecord,
	hasSavedTracktionEffect?: (state: SoundscaperNativePluginState) => boolean,
): Readonly<{ known: ReadonlySet<string>; available: ReadonlySet<string> }> {
	const known = new Set<string>()
	const available = new Set<string>()
	const states = nativeStates(project)
	const active = new Set(states.length ? nativePluginOfflineInstanceIds(project) : [])
	const inactive = new Set(states.length ? Array.from(inactiveNativeClipBindings(project), ({ effect }) => effect.params.instanceId) : [])
	for (const state of states) {
		const featureId = soundscaperNativePluginFeatureId(state.instanceId, state.format)
		known.add(featureId)
		if ((!active.has(state.instanceId) && (state.bypassed || inactive.has(state.instanceId))) || nativePluginRuntimeAvailable(state.instanceId, state.format)
			|| hasSavedTracktionEffect?.(state)) available.add(featureId)
	}
	return Object.freeze({ known, available })
}

/**
 * A missing exact host never executes as live. The canonical document and its
 * opaque state remain untouched; this projection bypasses only the affected
 * rack slots, or marks continuity frozen when a verified track render already
 * replaced that whole rack for playback.
 */
export function projectNativePluginPlayback<Project extends object>(
	project: Project,
	report: ProjectFeatureRequirementsReport | null,
	frozenTrackId: string | null = null,
	canonicalProject: object = project,
): Project {
	const record = project as DataRecord
	const canonical = canonicalProject as DataRecord
	const states = nativeStates(record)
	const unavailable = new Set((report?.items ?? []).flatMap((item) => (
		item.featureId.startsWith(SOUNDSCAPER_NATIVE_PLUGIN_FEATURE_PREFIX)
			&& item.availability !== 'available'
			&& item.declaredDisposition === 'bypass'
			&& item.disposition === 'bypassed'
			? [item.requirementId] : []
	)))
	if (unavailable.size === 0) return project
	const stateByInstance = new Map(states.map((state) => [state.instanceId, state]))
	const affected = new Set(states.filter((state) => (
		unavailable.has(soundscaperNativePluginRequirementId(state.instanceId))
	)).map((state) => state.instanceId))
	const frozen = new Set<string>()
	if (frozenTrackId !== null) {
		const target = dataArray(canonical.tracks).find((track) => track.id === frozenTrackId)
		if (target) for (const instanceId of rackNativeInstanceIds(target)) {
			if (affected.has(instanceId)) frozen.add(instanceId)
		}
	}
	const tracks = dataArray(record.tracks).map((track) => {
		if (track.type !== 'audio') return track
		const projected = projectRack(track, affected)
		return projected
	})
	const mixer = dataRecord(record.mixer)
	const projectedMixer = mixer ? Object.freeze({
		...mixer,
		groups: Object.freeze(dataArray(mixer.groups).map((owner) => projectRack(owner, affected))),
		sends: Object.freeze(dataArray(mixer.sends).map((owner) => projectRack(owner, affected))),
		cues: Object.freeze(dataArray(mixer.cues).map((owner) => projectRack(owner, affected))),
	}) : record.mixer
	const projectedStates = states.map((state) => {
		if (!affected.has(state.instanceId)) return state
		return Object.freeze({
			...state,
			bypassed: !frozen.has(state.instanceId),
			continuity: frozen.has(state.instanceId) ? 'frozen' as const : 'bypass' as const,
		})
	})
	for (const instanceId of affected) {
		if (!stateByInstance.has(instanceId)) throw new Error('Native plug-in playback state lost its identity.')
	}
	return Object.freeze({
		...record,
		tracks: Object.freeze(tracks),
		clips: Object.freeze(dataArray(record.clips).map(clip => clip.kind === 'audio' ? projectRack(clip, affected) : clip)),
		mixer: projectedMixer,
		master: projectRack(dataRecord(record.master) ?? {}, affected),
		nativePluginStates: Object.freeze(projectedStates),
	}) as Project
}

function projectRack(owner: DataRecord, affected: ReadonlySet<string>): DataRecord {
	if (!Array.isArray(owner.effects)) return owner
	let changed = false
	const effects = owner.effects.map((candidate) => {
		const effect = dataRecord(candidate)
		const instanceId = effect?.type === 'native-plugin' ? effect.params : null
		const id = dataRecord(instanceId)?.instanceId
		if (typeof id !== 'string' || !affected.has(id) || effect?.bypassed === true) return candidate
		changed = true
		return Object.freeze({ ...effect, bypassed: true })
	})
	return changed ? Object.freeze({ ...owner, effects: Object.freeze(effects) }) : owner
}

function rackNativeInstanceIds(owner: DataRecord): readonly string[] {
	return dataArray(owner.effects).flatMap((effect) => {
		if (effect.type !== 'native-plugin') return []
		const instanceId = dataRecord(effect.params)?.instanceId
		return typeof instanceId === 'string' ? [instanceId] : []
	})
}

function dataArray(value: unknown): readonly DataRecord[] {
	if (!Array.isArray(value)) return []
	const output: DataRecord[] = []
	for (const candidate of value) {
		const record = dataRecord(candidate)
		if (record) output.push(record)
	}
	return output
}

function dataRecord(value: unknown): DataRecord | null {
	return value && typeof value === 'object' && !Array.isArray(value) ? value as DataRecord : null
}
