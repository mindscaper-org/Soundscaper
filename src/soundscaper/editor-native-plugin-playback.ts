/* SPDX-License-Identifier: AGPL-3.0-only */

import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import type {
	ProjectFeatureRequirement,
	ProjectFeatureRequirementsManifest,
	ProjectFeatureRequirementsReport,
} from '../common/editor/project-feature-requirements.ts'
import { nativePluginRuntimeAvailable } from '../common/editor/native-plugin-realtime-node.js'
import {
	SOUNDSCAPER_NATIVE_PLUGIN_STATE_LIMITS,
	type SoundscaperNativePluginFormat,
	type SoundscaperNativePluginState,
} from './editor-native-plugin-state.ts'
import { arrayOrEmpty } from '../common/foundation/array-admission.ts';
import { isNonArrayObject } from '../common/foundation/non-array-object.ts';

export const SOUNDSCAPER_NATIVE_PLUGIN_REQUIREMENT_PREFIX = 'soundscaper.native-plugin.'
export const SOUNDSCAPER_NATIVE_PLUGIN_FEATURE_PREFIX = 'org.soundscaper.native-plugin.'

type DataRecord = Readonly<Record<string, unknown>>

const TEXT_ENCODER = new TextEncoder()
const instanceDigests = new Map<string, string>()

export function soundscaperNativePluginRequirementId(instanceId: string): string {
	return `${SOUNDSCAPER_NATIVE_PLUGIN_REQUIREMENT_PREFIX}${instanceDigest(instanceId)}`
}

export function soundscaperNativePluginFeatureId(
	instanceId: string,
	format: SoundscaperNativePluginFormat,
): string {
	return `${SOUNDSCAPER_NATIVE_PLUGIN_FEATURE_PREFIX}${format}.${instanceDigest(instanceId)}`
}

/** Own one bypass requirement per persisted native instance. */
export function reconcileSoundscaperNativePluginRequirements(
	project: DataRecord,
	manifest: ProjectFeatureRequirementsManifest,
): ProjectFeatureRequirementsManifest {
	return createSoundscaperNativePluginRequirementReconciler(project)(manifest)
}

/** Reuse the expected rows across the manifests checked within one validation. */
export function createSoundscaperNativePluginRequirementReconciler(project: DataRecord):
	(manifest: ProjectFeatureRequirementsManifest) => ProjectFeatureRequirementsManifest {
	let index: ReturnType<typeof nativeRequirementIndex> | undefined
	return manifest => {
		const { expected, byId } = index ??= nativeRequirementIndex(project)
		const retained: ProjectFeatureRequirement[] = []
		for (const requirement of manifest.requirements) {
			const reservedId = requirement.id.startsWith(SOUNDSCAPER_NATIVE_PLUGIN_REQUIREMENT_PREFIX)
			const reservedFeature = requirement.featureId.startsWith(SOUNDSCAPER_NATIVE_PLUGIN_FEATURE_PREFIX)
			if (!reservedId && !reservedFeature) {
				retained.push(requirement)
				continue
			}
			const exact = byId.get(requirement.id)
			if (!exact || JSON.stringify(requirement) !== (exact.serialized ??= JSON.stringify(exact.requirement))) {
				throw new TypeError('A reserved native plug-in requirement conflicts with baseline project state.')
			}
		}
		return Object.freeze({
			schemaVersion: 2 as const,
			requirements: Object.freeze([...retained, ...expected]),
		})
	}
}

function nativeRequirementIndex(project: DataRecord) {
	const expected = nativeStates(project).map(nativeRequirement)
	const byId = new Map<string, { readonly requirement: ProjectFeatureRequirement; serialized?: string }>()
	for (const requirement of expected) byId.set(requirement.id, { requirement })
	return { expected, byId }
}

export function nativePluginCapabilitySets(
	project: DataRecord,
): Readonly<{ known: ReadonlySet<string>; available: ReadonlySet<string> }> {
	const known = new Set<string>()
	const available = new Set<string>()
	for (const state of nativeStates(project)) {
		const featureId = soundscaperNativePluginFeatureId(state.instanceId, state.format)
		known.add(featureId)
		if (nativePluginRuntimeAvailable(state.instanceId, state.format)) available.add(featureId)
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
	if (!report) return project
	let unavailable: Set<string> | undefined
	for (const item of report.items) {
		if (item.featureId.startsWith(SOUNDSCAPER_NATIVE_PLUGIN_FEATURE_PREFIX)
			&& item.availability !== 'available'
			&& item.declaredDisposition === 'bypass'
			&& item.disposition === 'bypassed') {
			(unavailable ??= new Set()).add(item.requirementId)
		}
	}
	if (!unavailable) return project
	const record = project as DataRecord
	const canonical = canonicalProject as DataRecord
	const states = nativeStates(record)
	const affected = new Set<string>()
	for (const { instanceId } of states) {
		if (unavailable.has(soundscaperNativePluginRequirementId(instanceId))) affected.add(instanceId)
	}
	const frozen = new Set<string>()
	if (frozenTrackId !== null) {
		const target = dataArray(canonical.tracks).find((track) => track.id === frozenTrackId)
		if (target) for (const instanceId of rackNativeInstanceIds(target)) {
			if (affected.has(instanceId)) frozen.add(instanceId)
		}
	}
	const bypassRack = (rack: DataRecord) => projectRack(rack, affected)
	const tracks = projectRackCollection(record.tracks, track => track.type === 'audio' ? bypassRack(track) : track)
	const clips = projectAudioClipRacks(record.clips, affected)
	const projectedMixer = projectMixerRacks(record.mixer, bypassRack)
	const projectedStates = states.map((state) => {
		if (!affected.has(state.instanceId)) return state
		return Object.freeze({
			...state,
			bypassed: !frozen.has(state.instanceId),
			continuity: frozen.has(state.instanceId) ? 'frozen' as const : 'bypass' as const,
		})
	})
	return Object.freeze({
		...record,
		...(!!clips && { clips }),
		tracks,
		mixer: projectedMixer,
		master: bypassRack(dataRecord(record.master) ?? {}),
		nativePluginStates: Object.freeze(projectedStates),
	}) as Project
}

function nativeRequirement({ instanceId, format }: SoundscaperNativePluginState): ProjectFeatureRequirement {
	const digest = instanceDigest(instanceId)
	return Object.freeze({
		id: `${SOUNDSCAPER_NATIVE_PLUGIN_REQUIREMENT_PREFIX}${digest}`,
		featureId: `${SOUNDSCAPER_NATIVE_PLUGIN_FEATURE_PREFIX}${format}.${digest}`,
		displayName: `Native ${format.toUpperCase()} plug-in`,
		disposition: 'bypass' as const,
		fallback: null,
	})
}

function nativeStates(project: DataRecord): readonly SoundscaperNativePluginState[] {
	return Array.isArray(project.nativePluginStates)
		? project.nativePluginStates as readonly SoundscaperNativePluginState[]
		: Object.freeze([])
}

function projectAudioClipRacks(value: unknown, affected: ReadonlySet<string>): readonly unknown[] | undefined {
	if (!Array.isArray(value)) return undefined
	const clips: readonly unknown[] = value
	let projected: unknown[] | undefined
	for (const [index, candidate] of clips.entries()) {
		const clip = dataRecord(candidate)
		if (clip?.kind !== 'audio') continue
		const result = projectRack(clip, affected)
		if (result !== clip) (projected ??= [...clips])[index] = result
	}
	return projected && Object.freeze(projected)
}

function projectMixerRacks(value: unknown, bypassRack: (rack: DataRecord) => DataRecord): unknown {
	const mixer = dataRecord(value)
	if (!mixer) return value
	const groups = projectRackCollection(mixer.groups, bypassRack)
	const sends = projectRackCollection(mixer.sends, bypassRack)
	const cues = projectRackCollection(mixer.cues, bypassRack)
	return groups === mixer.groups && sends === mixer.sends && cues === mixer.cues && Object.isFrozen(mixer)
		? mixer : Object.freeze({ ...mixer, groups, sends, cues })
}

function projectRackCollection(value: unknown, project: (rack: DataRecord) => DataRecord): readonly DataRecord[] {
	const owners: readonly unknown[] = arrayOrEmpty(value)
	let projected: DataRecord[] | undefined
	for (const [index, candidate] of owners.entries()) {
		const owner = dataRecord(candidate)
		const updated = owner && project(owner)
		if (!owner || updated !== owner) {
			// Every earlier entry was already checked and kept as-is.
			projected ??= owners.slice(0, index) as DataRecord[]
		}
		if (updated) projected?.push(updated)
	}
	if (projected) return Object.freeze(projected)
	const retained = owners as readonly DataRecord[]
	return Object.isFrozen(retained) ? retained : Object.freeze(retained.slice())
}

function projectRack(owner: DataRecord, affected: ReadonlySet<string>): DataRecord {
	if (!Array.isArray(owner.effects)) return owner
	const rack: readonly unknown[] = owner.effects
	let effects: unknown[] | undefined
	for (let index = 0; index < rack.length; index += 1) {
		const effect = dataRecord(rack[index])
		const instanceId = effect?.type === 'native-plugin' ? effect.params : null
		const id = dataRecord(instanceId)?.instanceId
		if (typeof id !== 'string' || !affected.has(id) || effect?.bypassed === true) continue
		effects ??= rack.slice()
		effects[index] = Object.freeze({ ...effect, bypassed: true })
	}
	return effects ? Object.freeze({ ...owner, effects: Object.freeze(effects) }) : owner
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
	return isNonArrayObject(value) ? value as DataRecord : null
}

function instanceDigest(instanceId: string): string {
	const cached = instanceDigests.get(instanceId)
	if (cached !== undefined) return cached
	const bytes = TEXT_ENCODER.encode(instanceId)
	const digest = bytesToHex(sha256(bytes))
	if (typeof instanceId !== 'string' || bytes.byteLength > SOUNDSCAPER_NATIVE_PLUGIN_STATE_LIMITS.maximumIdentifierBytes) return digest
	if (instanceDigests.size >= SOUNDSCAPER_NATIVE_PLUGIN_STATE_LIMITS.maximumEntries) {
		const oldest = instanceDigests.keys().next().value
		if (oldest !== undefined) instanceDigests.delete(oldest)
	}
	instanceDigests.set(instanceId, digest)
	return digest
}
