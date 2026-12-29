/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
	createAudioTrack,
} from '../src/common/editor/project-media-factory.ts';
import { verifyProjectFallbackIntegrity } from '../src/common/editor/project-fallback-integrity.ts'
import { createAudioEditorProjectV17 } from '../src/common/editor/project-v17.ts'
import {
	importSoundscaperAudacityProject,
} from '../src/soundscaper/editor-audacity-project-import.ts'
import {
	loadSoundscaperProject,
} from '../src/soundscaper/editor-project.ts'
import { validateSoundscaperProject } from '../src/soundscaper/editor-project-validation.ts'
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

const NOW = '2026-08-14T10:00:00.000Z'

test('Audacity interchange promotes exact V17 output into the baseline without widening native migration', async () => {
	const decoded = createAudioEditorProjectV17({
		id: 'audacity-import',
		title: 'Audacity import',
		now: NOW,
		revision: 7,
		tracks: [createAudioTrack({
			id: 'voice',
			name: 'Voice',
			clipIds: [],
			envelope: [{ frame: 0, value: 0.75 }],
			opaqueExtensions: { audacity: nestedOpaqueState(24) },
		})],
		sequences: [{ id: 'main-sequence', trackIds: ['voice'] }],
		primarySequenceId: 'main-sequence',
		opaqueExtensions: { audacity: { projectVersion: '3.7' } },
	})
	const original = structuredClone(decoded)

	assert.throws(() => loadSoundscaperProject(decoded), /re-import/iu)
	const imported = importSoundscaperAudacityProject(decoded)

	assert.deepEqual([imported.schemaFamily, imported.schemaVersion], ['soundscaper', 1])
	assert.equal(imported.id, decoded.id)
	assert.equal(imported.title, decoded.title)
	assert.equal(imported.revision, decoded.revision)
	assert.equal(imported.createdAt, decoded.createdAt)
	assert.equal(imported.updatedAt, decoded.updatedAt)
	assert.deepEqual(imported.opaqueExtensions, decoded.opaqueExtensions)
	assert.deepEqual(imported.tracks[0]?.opaqueExtensions, decoded.tracks[0]?.opaqueExtensions)
	assert.equal(Object.hasOwn(imported.tracks[0]!, 'envelope'), false)
	assert.equal(imported.automationLanes.length, 1)
	assert.deepEqual(imported.automationLanes[0]!.address, { kind: 'strip', strip: { kind: 'track', id: 'voice' }, parameterId: 'gain' })
	assert.deepEqual(imported.automationLanes[0]!.points.map(({ position, value }) => [position, value]), [[0, 0.75]])
	assert.deepEqual(imported.mixer.edges.map(({ id }) => id), [
		'assignment:track:voice:master',
		'assignment:master:output:main',
	])
	assert.equal(validateSoundscaperProject(imported), true)
	const admission = await verifyProjectFallbackIntegrity(imported, {})
	assert.doesNotThrow(() => admission.assertCurrent(imported))
	const changedOpaqueState = structuredClone(imported)
	let opaque = (changedOpaqueState.tracks[0]!.opaqueExtensions as Record<string, unknown>)
		.audacity as Record<string, unknown>
	for (let index = 0; index < 24; index += 1) opaque = opaque.child as Record<string, unknown>
	opaque.nativeTrackId = 43
	assert.throws(() => admission.assertCurrent(changedOpaqueState), /admission changed/iu)
	assert.deepEqual(decoded, original)
	assert.throws(() => importSoundscaperAudacityProject({ ...decoded, schemaVersion: 16 }), /V17|schema/iu)
})

function nestedOpaqueState(depth: number): Readonly<Record<string, unknown>> {
	let value: Readonly<Record<string, unknown>> = Object.freeze({ nativeTrackId: 42 })
	for (let index = 0; index < depth; index += 1) value = Object.freeze({ child: value })
	return value
}

test('import uses the supplied absolute gain automation without thinning its legacy staging envelope', () => {
	const track = createAudioTrack({ id: 'dense-staging', envelope: createFixtureArray(4_097, (frame) => ({
		frame, value: frame % 2,
	})) })
	const other = createAudioTrack({ id: 'short-staging', envelope: [{ frame: 0, value: 0.5 }] })
	const decoded = createAudioEditorProjectV17({ id: 'dense-gain-import', now: NOW, tracks: [track, other] })
	const lane = {
		id: 'explicit-track-gain', address: { kind: 'strip', strip: { kind: 'track', id: track.id }, parameterId: 'gain' },
		timebase: 'absolute-samples', points: [{ id: 'explicit-start', position: 0, value: 0.75 }], segments: [],
	} as const
	const imported = importSoundscaperAudacityProject(decoded, { automationLanes: [lane], sendTaps: [] })
	assert.deepEqual(imported.automationLanes.map(({ id, points }) => [id, points.map(({ value }) => value)]), [
		['imported-volume:2', [0.5]], [lane.id, [0.75]],
	])
})
