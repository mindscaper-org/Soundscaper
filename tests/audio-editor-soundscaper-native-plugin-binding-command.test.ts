/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict'
import test from 'node:test'

import type { NativePluginRackEffect } from '../src/common/editor/native-plugin-effect.ts'
import { createSoundscaperNativePluginActions } from '../src/soundscaper/editor-native-plugin-actions.ts'
import {
	createSoundscaperProjectHistory,
	executeSoundscaperProjectCommand,
	redoSoundscaperProjectCommand,
	undoSoundscaperProjectCommand,
} from '../src/soundscaper/editor-project-history.ts'
import type { SoundscaperNativePluginBindingCommand } from '../src/soundscaper/editor-project-commands.ts'
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts'
import { createSoundscaperNativePluginProjectBinding } from '../src/common/editor/ui/soundscaper-native-plugin-project-binding.ts'
import type { AudioEditorCommand } from '../src/common/editor/commands/protocol.ts'
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts'
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts'
import { audioRenderCustody } from './helpers/audio-render-custody.ts'
import { clipboardProject } from './helpers/clipboard-source-custody.ts'

const NOW = '2026-08-24T00:00:00.000Z'

test('native plug-in authoring publishes the rack slot and state in one undoable V29 revision', () => {
	const initial = project()
	const history = createSoundscaperProjectHistory(initial)
	const authored = executeSoundscaperProjectCommand(history, binding('author'), { now: NOW })

	assert.equal(authored.present.revision, initial.revision + 1)
	assert.deepEqual(nativeEffects(authored.present), [effect()])
	assert.deepEqual(authored.present.nativePluginStates, [state()])
	assert.equal(authored.undoStack.length, 1)

	const undone = undoSoundscaperProjectCommand(authored)
	assert.deepEqual(nativeEffects(undone.present), [])
	assert.deepEqual(undone.present.nativePluginStates, [])
	assert.equal(undone.undoStack.length, 0)

	const redone = redoSoundscaperProjectCommand(undone)
	assert.deepEqual(nativeEffects(redone.present), [effect()])
	assert.deepEqual(redone.present.nativePluginStates, [state()])
})

test('the product binding action dispatches exactly one playback-visible canonical commit', () => {
	let history = createSoundscaperProjectHistory(project())
	const calls: Array<Readonly<{ command: unknown; options: unknown }>> = []
	const controller = {
		get project() { return history.present },
		actions: { edit: { commit: (
			command: unknown,
			_selection: Readonly<Record<string, never>>,
			options: Readonly<{ skipPlaybackEngine?: boolean }>,
		) => {
			calls.push({ command, options })
			history = executeSoundscaperProjectCommand(history, command as never, { now: NOW })
			return history.present
		} } },
	}
	const actions = createSoundscaperNativePluginActions(controller)
	const result = actions.commitBinding({
		operation: 'author', trackId: 'track-1',
		effect: effect() as unknown as Readonly<Record<string, unknown>>, state: state(),
	})

	assert.equal(calls.length, 1)
	assert.deepEqual(calls[0]?.options, {}, 'rack publication must reach the playback engine')
	assert.equal(result.project, history.present)
	assert.equal(result.effectId, 'native-effect-1')
	assert.deepEqual(nativeEffects(history.present), [effect()])
	assert.deepEqual(history.present.nativePluginStates, [state()])
})

void test('authoring a plug-in after Scape Open reuses the detached rack edit without cloning the project again', async context => {
	const fixture = await audioRenderCustody(context)
	const pcm = Float32Array.of(0.125, -0, -0.5, 0.375)
	const source = createAudioSource({ id: 'dialogue', frameCount: pcm.length, channelCount: 1 })
	const clip = createAudioClip({ id: 'line', sourceId: source.id, durationFrames: pcm.length })
	const initial = createSoundscaperProject({ id: 'binding-reopened', sources: [source], clips: [clip],
		tracks: [createAudioTrack({ id: 'track-1' }), createAudioTrack({ id: 'voice', clipIds: [clip.id] })] })
	const authored = createSoundscaperProject({ ...initial,
		metadata: { ...initial.metadata, comments: 'Session notes Ω 🎙 '.repeat(2_048) } })
	await fixture.open(authored, new Map([[source.id, [pcm]]]))
	const before = clipboardProject(fixture.controller.project)
	const exactMix = await fixture.render(pcm.length)
	const addedEffect = effect({ bypassed: true })
	const addedState = state({ bypassed: true, continuity: 'bypass' })
	const actions = createSoundscaperNativePluginActions({
		get project() { return fixture.controller.project },
		actions: { edit: { commit(command, selection, options) {
			return fixture.controller.actions.edit.commit(command as AudioEditorCommand, selection, options)
		} } },
	})
	const clone = structuredClone
	let wholeProjects = 0
	const probe = context.mock.method(globalThis, 'structuredClone', (value: unknown, options?: StructuredSerializeOptions) => {
		if (value && typeof value === 'object' && 'id' in value && value.id === authored.id
			&& new Error().stack?.includes('at applyNativePluginBindingCommand')) wholeProjects += 1
		return clone(value, options)
	})
	try {
		actions.commitBinding({ operation: 'author', trackId: 'track-1', effect: { ...addedEffect }, state: addedState })
	} finally { probe.mock.restore() }
	const edited = clipboardProject(fixture.controller.project)
	assert.equal(edited.revision, before.revision + 1)
	assert.deepEqual(nativeEffects(before), [])
	assert.deepEqual(nativeEffects(edited), [addedEffect])
	assert.deepEqual(edited.nativePluginStates, [addedState])
	assert.deepEqual(edited.metadata, before.metadata)
	assert.notStrictEqual(edited.metadata, before.metadata)
	assert.deepEqual(edited.clips, before.clips)
	assertPcmChannelsEqual(await fixture.render(pcm.length), exactMix, 'independent dialogue after binding')
	await fixture.controller.actions.edit.undo()
	assert.deepEqual(nativeEffects(clipboardProject(fixture.controller.project)), [])
	await fixture.controller.actions.edit.redo()
	assert.deepEqual(nativeEffects(clipboardProject(fixture.controller.project)), [addedEffect])
	context.diagnostic(`${String(wholeProjects)} full-document clones in native rack binding`)
	assert.equal(wholeProjects, 1)
})

test('undoing a hosted plug-in bypass restores the rack and saved state in one step', () => {
	let history = executeSoundscaperProjectCommand(createSoundscaperProjectHistory(project()), binding('author'), { now: NOW })
	const original = history
	const commit = (command: unknown) => {
		history = executeSoundscaperProjectCommand(history, command as AudioEditorCommand, { now: NOW })
		return history.present
	}
	const editing = { get project() { return history.present }, actions: { edit: { commit } } }
	const nativePlugins = createSoundscaperNativePluginActions(editing)
	const projectBinding = createSoundscaperNativePluginProjectBinding({
		get project() { return history.present },
		getSnapshot: () => ({ selectedTrackId: 'track-1' }),
		actions: { nativePlugins, effects: {
			update(_scope, trackId, effectId, changes) {
				return commit({ type: 'effect/update', scope: 'track', trackId, effectId, changes })
			},
		} },
	})
	// This is the sequence used by the renderer after its control reply. The
	// persisted state update must join the corresponding rack bypass.
	editing.actions.edit.commit({ type: 'effect/update', scope: 'track', trackId: 'track-1',
		effectId: 'native-effect-1', changes: { bypassed: true } })
	projectBinding.setBypassed('native-instance-1', true)
	assert.equal(history.present.nativePluginStates[0]?.bypassed, true)
	assert.equal(history.undoStack.length, original.undoStack.length + 1)
	const undone = undoSoundscaperProjectCommand(history)
	assert.deepEqual(nativeEffects(undone.present), [effect()])
	assert.deepEqual(undone.present.nativePluginStates, [state()])
})

test('saving unchanged opaque plug-in state leaves a multi-effect project clean', () => {
	let history = executeSoundscaperProjectCommand(createSoundscaperProjectHistory(project()), binding('author'), { now: NOW })
	history = executeSoundscaperProjectCommand(history, binding('author', {
		effect: effect({ id: 'native-effect-2', params: { instanceId: 'native-instance-2', latencyFrames: 128 } }),
		state: state({ instanceId: 'native-instance-2' }),
	}), { now: NOW })
	const previous = history
	const nativePlugins = createSoundscaperNativePluginActions({
		get project() { return history.present },
		actions: { edit: { commit(command) {
			history = executeSoundscaperProjectCommand(history, command as AudioEditorCommand, { now: NOW })
			return history.present
		} } },
	})
	nativePlugins.upsert(state())
	assert.equal(history, previous)
})

test('a late native state failure cannot publish the otherwise valid rack mutation', () => {
	const history = createSoundscaperProjectHistory(project())
	const invalid = binding('author', {
		state: state({ stateBody: {
			...state().stateBody,
			bodyId: `native-plugin-state:${'d'.repeat(64)}`,
		} }),
	})

	assert.throws(
		() => executeSoundscaperProjectCommand(history, invalid),
		/derived from its SHA-256/iu,
	)
	assert.deepEqual(nativeEffects(history.present), [])
	assert.deepEqual(history.present.nativePluginStates, [])
	assert.equal(history.undoStack.length, 0)
})

test('a generic rack command cannot bypass the atomic native plug-in binding', () => {
	const initial = project()
	const history = createSoundscaperProjectHistory(initial)

	assert.throws(() => executeSoundscaperProjectCommand(history, {
		type: 'effect/add', scope: 'track', trackId: 'track-1', effect: effect(),
	} as never), /native plug-in.*binding|atomic native/iu)
	assert.throws(() => executeSoundscaperProjectCommand(history, {
		type: 'track/add',
		track: {
			...structuredClone(initial.tracks[0]),
			id: 'track-2', name: 'Track 2', effects: [effect({ id: 'native-effect-2' })],
		},
	} as never), /native plug-in.*binding|atomic native/iu)
	assert.deepEqual(nativeEffects(history.present), [])
	assert.deepEqual(history.present.nativePluginStates, [])
	assert.equal(history.undoStack.length, 0)
})

test('a generic rack update cannot change the instance or binary identity of the same native slot', () => {
	const authored = executeSoundscaperProjectCommand(
		createSoundscaperProjectHistory(project()), binding('author'), { now: NOW },
	)
	for (const changes of [
		{ params: { instanceId: 'native-instance-2' } },
		{ context: { binarySha256: 'd'.repeat(64) } },
		{ context: { stablePluginId: 'org.example.different' } },
		{ context: { format: 'vst3' } },
	]) {
		assert.throws(() => executeSoundscaperProjectCommand(authored, {
			type: 'effect/update', scope: 'track', trackId: 'track-1', effectId: 'native-effect-1', changes,
		}), /atomic native plug-in binding/iu)
	}
	const latencyChange = executeSoundscaperProjectCommand(authored, {
		type: 'effect/update', scope: 'track', trackId: 'track-1', effectId: 'native-effect-1',
		changes: { params: { latencyFrames: 256 } },
	}, { now: NOW })
	assert.deepEqual(nativeEffects(latencyChange.present), [
		effect({ params: { instanceId: 'native-instance-1', latencyFrames: 256 } }),
	])
})

test('authoring cannot share an already-bound native instance with a second rack slot', () => {
	const initial = createSoundscaperProjectHistory(project())
	const twoTracks = executeSoundscaperProjectCommand(initial, {
		type: 'track/add', track: { type: 'audio', id: 'track-2', name: 'Other track' },
	}, { now: NOW })
	const authored = executeSoundscaperProjectCommand(twoTracks, binding('author'), { now: NOW })
	assert.throws(() => executeSoundscaperProjectCommand(authored, binding('author', {
		trackId: 'track-2', effect: effect({ id: 'native-effect-2' }),
		state: state({ stateBody: body('d') }),
	}), { now: NOW }), /native plug-in instance.*already bound/iu)
	assert.deepEqual(authored.present.nativePluginStates, [state()])
	const removed = executeSoundscaperProjectCommand(authored, {
		type: 'effect/remove', scope: 'track', trackId: 'track-1', effectId: 'native-effect-1',
	}, { now: NOW })
	const replacementEffect = effect({ id: 'native-effect-2' })
	const replacementState = state({ stateBody: body('d') })
	const replaced = executeSoundscaperProjectCommand(removed, binding('author', {
		trackId: 'track-2', effect: replacementEffect, state: replacementState,
	}), { now: NOW })
	assert.deepEqual(nativeEffects(replaced.present), [])
	const replacementTrack = replaced.present.tracks.find(track => track.id === 'track-2')
	assert.ok(replacementTrack?.type === 'audio')
	assert.deepEqual(replacementTrack.effects, [replacementEffect])
	assert.deepEqual(replaced.present.nativePluginStates, [replacementState])
})

test('a saved duplicate native binding still reopens and allows unrelated track edits', () => {
	const twoTracks = executeSoundscaperProjectCommand(createSoundscaperProjectHistory(project()), {
		type: 'track/add', track: { type: 'audio', id: 'track-2', name: 'Other track' },
	}, { now: NOW })
	const { present } = executeSoundscaperProjectCommand(twoTracks, binding('author'), { now: NOW })
	const duplicate = effect({ id: 'native-effect-2' })
	const legacy = {
		...present, tracks: present.tracks.map(track => track.id === 'track-2' ? { ...track, effects: [duplicate] } : track),
	}
	const reopened = createSoundscaperProjectHistory(JSON.parse(JSON.stringify(legacy)))
	const edited = executeSoundscaperProjectCommand(reopened, {
		type: 'track/update', trackId: 'track-2', changes: { gain: 0.5 },
	}, { now: NOW })
	assert.deepEqual(edited.present.nativePluginStates, [state()])
	assert.deepEqual(nativeEffects(edited.present), [effect()])
	const secondTrack = edited.present.tracks.find(track => track.id === 'track-2')
	assert.ok(secondTrack?.type === 'audio')
	assert.equal(secondTrack.gain, 0.5)
	assert.deepEqual(secondTrack.effects, [duplicate])
})

test('native plug-in restore updates the exact rack slot and state in one reversible revision', () => {
	const authored = executeSoundscaperProjectCommand(
		createSoundscaperProjectHistory(project()), binding('author'), { now: NOW },
	)
	const restoredEffect = effect({ bypassed: true, params: {
		instanceId: 'native-instance-1', latencyFrames: 256,
	} })
	const restoredState = state({
		stateBody: body('e'), bypassed: true, continuity: 'bypass', latencySamples: 256,
	})
	const restored = executeSoundscaperProjectCommand(authored, binding('restore', {
		effect: restoredEffect, state: restoredState,
	}), { now: '2026-08-24T00:00:01.000Z' })

	assert.equal(restored.present.revision, authored.present.revision + 1)
	assert.deepEqual(nativeEffects(restored.present), [restoredEffect])
	assert.deepEqual(restored.present.nativePluginStates, [restoredState])
	assert.equal(restored.undoStack.length, authored.undoStack.length + 1)

	const undone = undoSoundscaperProjectCommand(restored)
	assert.deepEqual(nativeEffects(undone.present), [effect()])
	assert.deepEqual(undone.present.nativePluginStates, [state()])
})

test('a failed restore leaves both the prior rack projection and prior state untouched', () => {
	const authored = executeSoundscaperProjectCommand(
		createSoundscaperProjectHistory(project()), binding('author'), { now: NOW },
	)
	const before = JSON.stringify(authored)
	assert.throws(() => executeSoundscaperProjectCommand(authored, binding('restore', {
		effect: effect({ params: { instanceId: 'native-instance-1', latencyFrames: 256 } }),
		state: state({ latencySamples: 128 }),
	})), /runtime projection/iu)
	assert.equal(JSON.stringify(authored), before)
	assert.deepEqual(nativeEffects(authored.present), [effect()])
	assert.deepEqual(authored.present.nativePluginStates, [state()])
})

test('a state-only restore still owns one revision while an exact restore remains a no-op', () => {
	const authored = executeSoundscaperProjectCommand(
		createSoundscaperProjectHistory(project()), binding('author'), { now: NOW },
	)
	const restoredState = state({ stateBody: body('f') })
	const restored = executeSoundscaperProjectCommand(authored, binding('restore', {
		state: restoredState,
	}), { now: '2026-08-24T00:00:01.000Z' })
	assert.equal(restored.present.revision, authored.present.revision + 1)
	assert.deepEqual(nativeEffects(restored.present), [effect()])
	assert.deepEqual(restored.present.nativePluginStates, [restoredState])

	const noOp = executeSoundscaperProjectCommand(restored, binding('restore', {
		state: restoredState,
	}))
	assert.equal(noOp, restored)
})

test('removing native plug-in state retires its product-owned requirement', () => {
	const authored = executeSoundscaperProjectCommand(
		createSoundscaperProjectHistory(project()), binding('author'), { now: NOW },
	)
	const removed = executeSoundscaperProjectCommand(authored, {
		type: 'native-plugin-state/remove', instanceId: 'native-instance-1',
	} as never, { now: '2026-08-24T00:00:01.000Z' })

	assert.deepEqual(removed.present.nativePluginStates, [])
	assert.equal(removed.present.featureRequirements.requirements.some(({ id, featureId }) => (
		id.startsWith('soundscaper.native-plugin.')
		|| featureId.startsWith('org.soundscaper.native-plugin.')
	)), false)
})

test('generic rack removal atomically retires its native state and requirement', () => {
	const authored = executeSoundscaperProjectCommand(
		createSoundscaperProjectHistory(project()), binding('author'), { now: NOW },
	)
	const removed = executeSoundscaperProjectCommand(authored, {
		type: 'effect/remove', scope: 'track', trackId: 'track-1', effectId: 'native-effect-1',
	} as never, { now: '2026-08-24T00:00:01.000Z' })

	assert.deepEqual(nativeEffects(removed.present), [])
	assert.deepEqual(removed.present.nativePluginStates, [])
	assert.equal(removed.present.featureRequirements.requirements.some(({ id, featureId }) => (
		id.startsWith('soundscaper.native-plugin.')
		|| featureId.startsWith('org.soundscaper.native-plugin.')
	)), false)
	assert.equal(removed.present.revision, authored.present.revision + 1)

	const undone = undoSoundscaperProjectCommand(removed)
	assert.deepEqual(nativeEffects(undone.present), [effect()])
	assert.deepEqual(undone.present.nativePluginStates, [state()])
})

test('the narrow native binding command does not widen V29 generic mixed batches', () => {
	const history = createSoundscaperProjectHistory(project())
	assert.throws(() => executeSoundscaperProjectCommand(history, {
		type: 'batch',
		commands: [
			{ type: 'effect/add', scope: 'track', trackId: 'track-1', effect: effect() },
			{ type: 'native-plugin-state/upsert', state: state() },
		],
	} as never), /native-plugin-state|unsupported editor command/iu)
	assert.deepEqual(nativeEffects(history.present), [])
	assert.deepEqual(history.present.nativePluginStates, [])
})

function project() {
	return createSoundscaperProject({
		id: 'native-binding-v29', title: 'Atomic native binding', now: NOW,
		tracks: [{ type: 'audio', id: 'track-1', name: 'Track' }],
	} as never)
}

function binding(
	operation: SoundscaperNativePluginBindingCommand['operation'],
	overrides: Readonly<Record<string, unknown>> = {},
): SoundscaperNativePluginBindingCommand {
	return {
		type: 'native-plugin/bind', operation, trackId: 'track-1',
		effect: effect(), state: state(), ...overrides,
	} as SoundscaperNativePluginBindingCommand
}

function effect(overrides: Readonly<Record<string, unknown>> = {}): NativePluginRackEffect {
	return {
		id: 'native-effect-1', type: 'native-plugin', enabled: true, bypassed: false,
		params: { instanceId: 'native-instance-1', latencyFrames: 128 },
		context: {
			format: 'clap', stablePluginId: 'org.example.effect', binarySha256: 'b'.repeat(64),
		},
		...overrides,
	} as NativePluginRackEffect
}

function state(overrides: Readonly<Record<string, unknown>> = {}) {
	return {
		instanceId: 'native-instance-1', format: 'clap', stablePluginId: 'org.example.effect',
		binarySha256: 'b'.repeat(64), stateBody: body('c'), enabled: true, bypassed: false,
		continuity: 'live', latencySamples: 128, ...overrides,
	}
}

function body(digit: string) {
	const sha256 = digit.repeat(64)
	return {
		kind: 'native-plugin-state' as const,
		bodyId: `native-plugin-state:${sha256}`,
		byteLength: 1,
		sha256,
	}
}

function nativeEffects(projectValue: ReturnType<typeof project>): readonly unknown[] {
	return projectValue.tracks[0]?.type === 'audio' ? projectValue.tracks[0].effects : []
}
