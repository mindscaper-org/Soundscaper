/* SPDX-License-Identifier: AGPL-3.0-only */

import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import type {
	ProjectFeatureRequirement,
	ProjectFeatureRequirementsManifest,
} from '../common/editor/project-feature-requirement-types.ts'
import type { SoundscaperNativePluginFormat, SoundscaperNativePluginState } from './editor-native-plugin-state.ts'

export const SOUNDSCAPER_NATIVE_PLUGIN_REQUIREMENT_PREFIX = 'soundscaper.native-plugin.'
export const SOUNDSCAPER_NATIVE_PLUGIN_FEATURE_PREFIX = 'org.soundscaper.native-plugin.'

type DataRecord = Readonly<Record<string, unknown>>

const TEXT_ENCODER = new TextEncoder()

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
	const states = nativeStates(project)
	const expected = states.map(nativeRequirement)
	const byId = new Map(expected.map((requirement) => [requirement.id, requirement]))
	const retained: ProjectFeatureRequirement[] = []
	for (const requirement of manifest.requirements) {
		const reservedId = requirement.id.startsWith(SOUNDSCAPER_NATIVE_PLUGIN_REQUIREMENT_PREFIX)
		const reservedFeature = requirement.featureId.startsWith(SOUNDSCAPER_NATIVE_PLUGIN_FEATURE_PREFIX)
		if (!reservedId && !reservedFeature) {
			retained.push(requirement)
			continue
		}
		const exact = byId.get(requirement.id)
		if (!exact || !sameRequirement(requirement, exact)) {
			throw new TypeError('A reserved native plug-in requirement conflicts with baseline project state.')
		}
	}
	return Object.freeze({
		schemaVersion: 2 as const,
		requirements: Object.freeze([...retained, ...expected]),
	})
}

function nativeRequirement(state: SoundscaperNativePluginState): ProjectFeatureRequirement {
	return Object.freeze({
		id: soundscaperNativePluginRequirementId(state.instanceId),
		featureId: soundscaperNativePluginFeatureId(state.instanceId, state.format),
		displayName: `Native ${state.format.toUpperCase()} plug-in`,
		disposition: 'bypass' as const,
		fallback: null,
	})
}

export function nativeStates(project: DataRecord): readonly SoundscaperNativePluginState[] {
	return Array.isArray(project.nativePluginStates)
		? project.nativePluginStates as readonly SoundscaperNativePluginState[]
		: Object.freeze([])
}

function instanceDigest(instanceId: string): string {
	return bytesToHex(sha256(TEXT_ENCODER.encode(instanceId)))
}

function sameRequirement(left: ProjectFeatureRequirement, right: ProjectFeatureRequirement): boolean {
	return JSON.stringify(left) === JSON.stringify(right)
}
