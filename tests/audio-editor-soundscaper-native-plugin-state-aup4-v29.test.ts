/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'

import {
	audacityXmlChildren,
	createAudacityXmlNode,
	decodeAudacityBinaryXml,
	encodeAudacityBinaryXml,
} from '../src/common/editor/audacity-binary-xml.js'
import { decodeAup4ProjectTree } from '../src/common/editor/aup4-conversion.js'
import {
	initializeAup4Database, insertAup4SampleBlock, readAup4Document, readAup4SampleBlock, writeAup4Document,
} from '../src/common/editor/aup4-database.js'
import { createAup4ProjectTree, createAup4SampleBlock } from '../src/common/editor/aup4-profile.js'
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts'
import {
	embedSoundscaperNativePluginStatesInAup4,
	recoverSoundscaperNativePluginStatesFromAup4,
	SOUNDSCAPER_AUP4_NATIVE_PLUGIN_STATE_MAXIMUM_BYTES,
	SOUNDSCAPER_AUP4_NATIVE_PLUGIN_STATE_NODE,
} from '../src/soundscaper/editor-native-plugin-state-aup4.ts'
import { importSoundscaperAudacityProject } from '../src/soundscaper/editor-audacity-project-import.ts'
import {
	createSoundscaperProject,
	validateSoundscaperProject,
} from '../src/soundscaper/editor-project.ts'
import { SQL } from './helpers/aup4-database-harness.js'

const xmlChildren = audacityXmlChildren as unknown as (node: unknown, name: string) => readonly unknown[]

function body(bytes: Uint8Array) {
	const sha256 = createHash('sha256').update(bytes).digest('hex')
	return Object.freeze({
		kind: 'native-plugin-state' as const,
		bodyId: `native-plugin-state:${sha256}`,
		byteLength: bytes.byteLength,
		sha256,
	})
}

function state(instanceId: string, stateBody: ReturnType<typeof body>, format: 'vst3' | 'vst2' = 'vst3') {
	return Object.freeze({
		instanceId,
		format,
		stablePluginId: 'com.example.eq',
		binarySha256: 'ab'.repeat(32),
		stateBody,
		enabled: true,
		bypassed: false,
		continuity: 'live' as const,
		latencySamples: 64,
	})
}

test('AUP4 rejects aggregate plug-in state overflow before reading the bodies', async () => {
	const bodyCount = 9
	const byteLength = SOUNDSCAPER_AUP4_NATIVE_PLUGIN_STATE_MAXIMUM_BYTES / (bodyCount - 1)
	const project = createSoundscaperProject({
		id: 'aup4-native-state-over-budget',
		nativePluginStates: Array.from({ length: bodyCount }, (_, index) => {
			const sha256 = String(index).repeat(64)
			return state(`insert-${String(index)}`, { kind: 'native-plugin-state', bodyId: `native-plugin-state:${sha256}`, byteLength, sha256 })
		}),
	})
	await assert.rejects(() => embedSoundscaperNativePluginStatesInAup4(project, {
		loadNativePluginStateBody: () => { throw new Error('an over-budget export must not load a body') },
	}), /aggregate byte ceiling/u)
})

test('AUP4 refuses an incorrectly sized state Blob before copying it into memory', async () => {
	const stateBody = body(Uint8Array.of(1))
	const project = createSoundscaperProject({
		id: 'aup4-native-state-oversized-blob', nativePluginStates: [state('insert', stateBody)],
	})
	const blob = new Blob([Uint8Array.of(1, 2)])
	blob.arrayBuffer = () => Promise.reject(new Error('an incorrectly sized Blob must not be read'))
	await assert.rejects(() => embedSoundscaperNativePluginStatesInAup4(project, {
		loadNativePluginStateBody: () => blob,
	}), /changed byte length/u)
})

test('AUP4 rejects inconsistent byte lengths for the same plug-in body', async () => {
	const bytes = Uint8Array.of(1, 2)
	const descriptor = body(bytes)
	const project = createSoundscaperProject({
		id: 'aup4-native-state-inconsistent-body', nativePluginStates: [
			state('old', { ...descriptor, byteLength: 1 }), state('new', descriptor),
		],
	})
	await assert.rejects(() => embedSoundscaperNativePluginStatesInAup4(project, {
		loadNativePluginStateBody: () => bytes,
	}), /disagree on byte length/u)
})

test('AUP4 rejects unowned binary content in the native plug-in state root', async () => {
	const bytes = Uint8Array.of(1, 2)
	const project = createSoundscaperProject({
		id: 'aup4-native-state-root-payload', nativePluginStates: [state('insert', body(bytes))],
	})
	const portable = await embedSoundscaperNativePluginStatesInAup4(project, { loadNativePluginStateBody: () => bytes })
	const carrier = structuredClone(portable)
	const entries = (carrier.opaqueExtensions as { aup4UnknownNodes: { node: { content: unknown[] } }[] }).aup4UnknownNodes
	entries[0]!.node.content.push({ kind: 'blob', name: 'unowned', value: bytes })
	await assert.rejects(() => recoverSoundscaperNativePluginStatesFromAup4(carrier, {}), /inventory is malformed/u)
})

for (const format of ['vst3', 'vst2'] as const) test(`AUP4 V29 restores ${format} instances and deduplicated opaque bodies through binary XML`, async () => {
	const bytes = Uint8Array.from([0, 7, 13, 255])
	const stateBody = body(bytes)
	const original = createSoundscaperProject({
		id: 'aup4-native-state-v29',
		title: 'AUP4 native state',
		now: '2026-08-24T00:00:00.000Z',
		nativePluginStates: [state('insert-01', stateBody, format), state('insert-02', stateBody, format)],
	} as never)
	const portable = await embedSoundscaperNativePluginStatesInAup4(original, {
		loadNativePluginStateBody: (bodyId) => bodyId === stateBody.bodyId ? bytes : null,
	})
	const tree = createAup4ProjectTree(portable)
	const content = tree.content as { kind: string; node?: { name: string } }[]
	const ownedIndex = content.findIndex((entry) => entry.node?.name === SOUNDSCAPER_AUP4_NATIVE_PLUGIN_STATE_NODE)
	assert.ok(ownedIndex >= 0)
	const [extension] = content.splice(ownedIndex, 1)
	const masterIndex = content.findIndex((entry) => entry.node?.name === 'effects')
	assert.ok(masterIndex >= 0 && extension)
	content.splice(masterIndex, 0, extension)
	const encoded = encodeAudacityBinaryXml(tree)
	const reparsed = decodeAudacityBinaryXml(encoded.dictionary, encoded.document).root
	const decoded = await decodeAup4ProjectTree(reparsed, async () => null, {
		idFactory: (prefix: string) => `${prefix}-reopened`,
	})
	const imported = importSoundscaperAudacityProject(decoded.project)
	const browserProject = await recoverSoundscaperNativePluginStatesFromAup4(imported, {})
	assert.deepEqual(browserProject.nativePluginStates, [])
	const browserExport = await embedSoundscaperNativePluginStatesInAup4(browserProject, {})
	assert.deepEqual(
		xmlChildren(createAup4ProjectTree(browserExport), SOUNDSCAPER_AUP4_NATIVE_PLUGIN_STATE_NODE),
		xmlChildren(reparsed, SOUNDSCAPER_AUP4_NATIVE_PLUGIN_STATE_NODE),
	)
	const persisted = new Map<string, Uint8Array>()
	const recovered = await recoverSoundscaperNativePluginStatesFromAup4(imported, {
		persistNativePluginStateBody: (value, expected) => {
			persisted.set(expected.bodyId, Uint8Array.from(value))
			return expected
		},
	})

	assert.equal(validateSoundscaperProject(recovered), true)
	assert.deepEqual(recovered.nativePluginStates, original.nativePluginStates)
	assert.deepEqual(persisted.get(stateBody.bodyId), bytes)
	const recoveredExtensions = recovered.opaqueExtensions as Readonly<Record<string, unknown>>
	const unknownNodes = recoveredExtensions.aup4UnknownNodes as readonly Readonly<Record<string, unknown>>[]
	assert.equal(unknownNodes.some((entry) => (
		entry.kind === 'node'
		&& (entry.node as Readonly<Record<string, unknown>>)?.name
			=== SOUNDSCAPER_AUP4_NATIVE_PLUGIN_STATE_NODE
	)), false, 'persisted bodies must not remain duplicated inside the project document')
	const recoveredTree = createAup4ProjectTree(recovered)
	assert.equal(xmlChildren(recoveredTree, SOUNDSCAPER_AUP4_NATIVE_PLUGIN_STATE_NODE).length, 0)
	assert.equal(xmlChildren(recoveredTree, 'effects').length, 1)
	const reembedded = await embedSoundscaperNativePluginStatesInAup4(recovered, {
		loadNativePluginStateBody: (bodyId) => persisted.get(bodyId) ?? null,
	})
	assert.equal(xmlChildren(createAup4ProjectTree(reembedded), SOUNDSCAPER_AUP4_NATIVE_PLUGIN_STATE_NODE).length, 1)
})

test('AUP4 V29 refuses missing, drifted, duplicate and ambiguous native-state custody', async () => {
	const bytes = Uint8Array.from([1, 2, 3])
	const stateBody = body(bytes)
	const original = createSoundscaperProject({
		id: 'aup4-native-state-faults',
		title: 'AUP4 native faults',
		now: '2026-08-24T00:00:00.000Z',
		nativePluginStates: [state('insert-01', stateBody)],
	} as never)
	await assert.rejects(
		() => embedSoundscaperNativePluginStatesInAup4(original, {
			loadNativePluginStateBody: () => null,
		}),
		/unavailable/iu,
	)
	await assert.rejects(
		() => embedSoundscaperNativePluginStatesInAup4(original, {
			loadNativePluginStateBody: () => Uint8Array.from([9, 9, 9]),
		}),
		/SHA-256/iu,
	)

	const portable = await embedSoundscaperNativePluginStatesInAup4(original, {
		loadNativePluginStateBody: () => bytes,
	})
	await assert.rejects(recoverSoundscaperNativePluginStatesFromAup4(portable, {
		persistNativePluginStateBody: (value) => {
			assert.deepEqual(value, bytes)
			return body(Uint8Array.of(1, 2, 4))
		},
	}), /changed identity during persistence/u)
	const portableExtensions = portable.opaqueExtensions as Readonly<Record<string, unknown>>
	const extension = (portableExtensions.aup4UnknownNodes as readonly unknown[]).at(-1)
	const ambiguous = structuredClone(portable) as unknown as Record<string, unknown>
	ambiguous.nativePluginStates = []
	ambiguous.opaqueExtensions = {
		...portableExtensions,
		aup4UnknownNodes: [extension, structuredClone(extension)],
	}
	await assert.rejects(
		() => recoverSoundscaperNativePluginStatesFromAup4(ambiguous as never, {
			persistNativePluginStateBody: (_value, expected) => expected,
		}),
		/ambiguous/iu,
	)
})

void test('native AUP4 Open copies its owned carrier once and keeps exact original audio and state', async (context) => {
	const first = new Uint8Array(512 * 1024).fill(0xa3)
	const second = new Uint8Array(384 * 1024).fill(0xd7)
	const originals = new Map<string, Uint8Array<ArrayBuffer>>([[body(first).bodyId, first], [body(second).bodyId, second]])
	const pcm = Float32Array.of(0.125, -0, -0.5, 0.75)
	const source = createAudioSource({ id: 'preserved-pcm', sampleRate: 48_000, channelCount: 1, frameCount: pcm.length })
	const clip = createAudioClip({ id: 'preserved-clip', sourceId: source.id, durationFrames: pcm.length })
	const track = createAudioTrack({ id: 'preserved-track', clipIds: [clip.id] })
	const project = createSoundscaperProject({
		id: 'native-aup4-open-carrier', sampleRate: 48_000, sources: [source], clips: [clip], tracks: [track],
		nativePluginStates: [state('one', body(first)), state('shared', body(first)), state('two', body(second))],
	})
	await assert.rejects(embedSoundscaperNativePluginStatesInAup4({ ...project, schemaVersion: project.schemaVersion + 1 }, {
		loadNativePluginStateBody: () => assert.fail('an unsupported project must not request state bytes'),
	}), /exact Soundscaper project schema identity/u)
	const caller = structuredClone(project)
	const loadedStateIds: string[] = []
	const exportFields = context.mock.method(Reflect, 'ownKeys')
	const portable = await embedSoundscaperNativePluginStatesInAup4(caller, {
		async loadNativePluginStateBody(id) {
			await Promise.resolve()
			loadedStateIds.push(id)
			Object.assign(caller, { title: 'Edited while state is loading' })
			Object.assign(caller.nativePluginStates[2]!, { stablePluginId: 'caller-only.plugin' })
			return originals.get(id) ?? null
		},
	}).finally(() => { exportFields.mock.restore() })
	assert.deepEqual(loadedStateIds, [...originals.keys()])
	assert.equal(portable.title, project.title)
	assert.deepEqual(portable.nativePluginStates, project.nativePluginStates)
	const database = new SQL.Database()
	context.after(() => { database.close() })
	initializeAup4Database(database)
	const blockId = insertAup4SampleBlock(database, createAup4SampleBlock(pcm))
	const tree = createAup4ProjectTree(portable, new Map([[`${source.id}:0`, [{ blockId, start: 0, sampleCount: pcm.length }]]]))
	const independentNode = createAudacityXmlNode('independent-retained-data', [], [{
		kind: 'blob', name: 'data', value: Uint8Array.of(0, 0xeb, 0xff),
	}])
	tree.content.push({ kind: 'node', node: independentNode })
	writeAup4Document(database, encodeAudacityBinaryXml(tree), { autosave: false, journal: false })
	const reopenedDatabase = new SQL.Database(database.export())
	context.after(() => { reopenedDatabase.close() })
	const read = async () => {
		const saved = readAup4Document(reopenedDatabase)
		assert.ok(saved)
		const root = decodeAudacityBinaryXml(saved.dictionary, saved.document).root
		const decoded = await decodeAup4ProjectTree(root, (id: number) => readAup4SampleBlock(reopenedDatabase, id))
		return { root, decoded }
	}
	const { root, decoded } = await read()
	const [decodedSource] = decoded.sources
	assert.ok(decodedSource && 'channels' in decodedSource)
	assert.deepEqual(decodedSource.channels, [pcm])
	const imported = importSoundscaperAudacityProject(decoded.project)
	const originalCarrier = structuredClone(createAup4ProjectTree(imported))
	const persisted = new Map<string, Uint8Array>()
	const nativePayloadCopies: number[] = []
	const copy = globalThis.structuredClone
	const clone = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
		const payloadBytes = nativeAup4CarrierBytes(value, imported.id)
		if (payloadBytes) nativePayloadCopies.push(payloadBytes)
		return copy(value, options)
	})
	const bodyCopy = context.mock.method(Uint8Array, 'from', Uint8Array.from)
	let restored: Awaited<ReturnType<typeof recoverSoundscaperNativePluginStatesFromAup4>>
	try {
		restored = await recoverSoundscaperNativePluginStatesFromAup4(imported, {
			persistNativePluginStateBody: (bytes, expected) => {
				assert.equal(persisted.has(expected.bodyId), false)
				persisted.set(expected.bodyId, bytes.slice())
				bytes.fill(0)
				return expected
			},
		})
	} finally {
		bodyCopy.mock.restore()
		clone.mock.restore()
	}
	assert.deepEqual(restored.nativePluginStates, project.nativePluginStates)
	assert.deepEqual(persisted, originals)
	assert.deepEqual(restored.clips, imported.clips)
	assert.deepEqual(createAup4ProjectTree(imported), originalCarrier)
	const restoredTree = createAup4ProjectTree(restored)
	assert.equal(xmlChildren(restoredTree, SOUNDSCAPER_AUP4_NATIVE_PLUGIN_STATE_NODE).length, 0)
	assert.deepEqual(xmlChildren(restoredTree, 'independent-retained-data'), xmlChildren(root, 'independent-retained-data'))
	// The unknown-node inventory and the positional root template retain separate copies.
	assert.deepEqual(nativePayloadCopies, [2 * (first.byteLength + second.byteLength)])
	const copiedBodyLengths = bodyCopy.mock.calls.flatMap(({ arguments: [bytes] }) => (
		bytes instanceof Uint8Array && (bytes.byteLength === first.byteLength || bytes.byteLength === second.byteLength)
			? [bytes.byteLength] : []
	))
	assert.deepEqual(copiedBodyLengths, [first.byteLength, second.byteLength])
	const exportValidations = exportFields.mock.calls.filter(({ arguments: [record] }) => record === caller)
	assert.equal(exportValidations.length, 2, 'one complete validation enumerates the caller schema twice')

	const [ownedNode] = xmlChildren(root, SOUNDSCAPER_AUP4_NATIVE_PLUGIN_STATE_NODE)
	const [bodyNode] = xmlChildren(ownedNode, 'body')
	const { content } = bodyNode as Readonly<{ content: readonly Readonly<{ kind: string; value: unknown }>[] }>
	const payload = content.find(entry => entry.kind === 'blob')?.value
	assert.ok(payload instanceof Uint8Array)
	payload[0] = 0xff
	writeAup4Document(reopenedDatabase, encodeAudacityBinaryXml(root), { autosave: false, journal: false })
	const damaged = await read()
	let writes = 0
	await assert.rejects(recoverSoundscaperNativePluginStatesFromAup4(importSoundscaperAudacityProject(damaged.decoded.project), {
		persistNativePluginStateBody: (_bytes, expected) => { writes += 1; return expected },
	}), /failed SHA-256 or length verification/u)
	assert.equal(writes, 0)
})

function nativeAup4CarrierBytes(value: unknown, projectId: string): number {
	if (!value || typeof value !== 'object' || !('id' in value) || value.id !== projectId || !('opaqueExtensions' in value)) return 0
	const extensions = value.opaqueExtensions as Readonly<{
		aup4UnknownNodes: readonly unknown[]
		aup4RootTemplate: Readonly<{ node: Readonly<{ content: readonly unknown[] }> }>
	}>
	const buffers = new Set<ArrayBuffer>()
	for (const entry of [...extensions.aup4UnknownNodes, ...extensions.aup4RootTemplate.node.content]) {
		const { node } = entry as Readonly<{ node?: Readonly<{ name: string }> }>
		if (node?.name !== SOUNDSCAPER_AUP4_NATIVE_PLUGIN_STATE_NODE) continue
		for (const child of xmlChildren(node, 'body')) {
			const { content } = child as Readonly<{ content: readonly Readonly<{ value?: unknown }>[] }>
			for (const { value: bytes } of content) {
				if (bytes instanceof Uint8Array && bytes.buffer instanceof ArrayBuffer) buffers.add(bytes.buffer)
			}
		}
	}
	return [...buffers].reduce((sum, buffer) => sum + buffer.byteLength, 0)
}

void test('ordinary AUP4 Open normalizes its already detached carrier without copying it again', async context => {
	const pcm = Float32Array.of(0.125, -0, -0.5, 0.75)
	const opaque = new Uint8Array(256 * 1024).fill(0xa6)
	opaque[0] = 0xff
	const source = createAudioSource({ id: 'plain-aup4-pcm', sampleRate: 48_000, channelCount: 1, frameCount: pcm.length })
	const clip = createAudioClip({ id: 'plain-aup4-clip', sourceId: source.id, durationFrames: pcm.length })
	const project = createSoundscaperProject({ id: 'plain-aup4-copy-count', sampleRate: 48_000, sources: [source], clips: [clip],
		tracks: [createAudioTrack({ id: 'plain-aup4-track', clipIds: [clip.id] })] })
	const database = new SQL.Database()
	context.after(() => { database.close() })
	initializeAup4Database(database)
	const blockId = insertAup4SampleBlock(database, createAup4SampleBlock(pcm))
	const tree = createAup4ProjectTree(project, new Map([[`${source.id}:0`, [{ blockId, start: 0, sampleCount: pcm.length }]]]))
	tree.content.push({ kind: 'node', node: createAudacityXmlNode('ordinary-retained-data', [], [{ kind: 'blob', name: 'data', value: opaque }]) })
	writeAup4Document(database, encodeAudacityBinaryXml(tree), { autosave: false, journal: false })
	const saved = readAup4Document(database)
	assert.ok(saved)
	const root = decodeAudacityBinaryXml(saved.dictionary, saved.document).root
	const decoded = await decodeAup4ProjectTree(root, (id: number) => readAup4SampleBlock(database, id))
	const [decodedSource] = decoded.sources
	assert.ok(decodedSource && 'channels' in decodedSource)
	assert.deepEqual(decodedSource.channels, [pcm])
	const imported = importSoundscaperAudacityProject(decoded.project)
	let carrierCopies = 0
	const copy = globalThis.structuredClone
	const clone = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
		if (value && typeof value === 'object' && 'id' in value && value.id === imported.id
			&& 'opaqueExtensions' in value && 'tracks' in value) carrierCopies++
		return copy(value, options)
	})
	const restored = await recoverSoundscaperNativePluginStatesFromAup4(imported, {
		persistNativePluginStateBody: () => assert.fail('an ordinary project must not persist a native plug-in body'),
	}).finally(() => { clone.mock.restore() })
	assert.deepEqual(restored, imported)
	assert.notEqual(restored, imported)
	const originalNodes = xmlChildren(createAup4ProjectTree(imported), 'ordinary-retained-data')
	const restoredNodes = xmlChildren(createAup4ProjectTree(restored), 'ordinary-retained-data')
	assert.equal(restoredNodes.length, 1)
	assert.deepEqual(restoredNodes, originalNodes)
	const findPayload = (value: typeof restored) => {
		const { aup4UnknownNodes } = value.opaqueExtensions as {
			aup4UnknownNodes: readonly { node: { name: string; content: readonly { kind: string; value: unknown }[] } }[]
		}
		const payload = aup4UnknownNodes.find(({ node }) => node.name === 'ordinary-retained-data')?.node.content
			.find(({ kind }) => kind === 'blob')?.value
		assert.ok(payload instanceof Uint8Array)
		return payload
	}
	const payload = findPayload(restored)
	assert.deepEqual(payload, opaque)
	assert.notEqual(payload.buffer, findPayload(imported).buffer)
	payload[0] = 0
	assert.deepEqual(findPayload(imported), opaque)
	assert.equal(carrierCopies, 1, 'the normalized plain AUP4 carrier was detached once')
})
