/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createEffect } from '../src/common/editor/effects.js';
import type { MixerEdgeV21 } from '../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProjectRecoveryCopy, inspectSoundscaperProjectRecovery } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';

for (const damage of ['unrelated-metadata', 'groups', 'sends', 'send-and-route', 'dangling-route'] as const) {
	void test(`mixer rack recovery preserves the intact authoring graph through ${damage}`, async context => {
		const { store, base, original } = await fixture(context);
		const field = damage === 'groups' ? 'groups' : 'sends';
		const damagedSlot = damage === 'groups' ? 1 : 0;
		const path = `mixer.${field}[0].effects[${damagedSlot}]`;
		const strip = original.mixer[field][0];
		assert.ok(strip && strip.effects[damagedSlot]);
		const healthy = strip.effects.filter((_, index) => index !== damagedSlot);
		const mainRouteId = 'assignment:master:output:main';
		const edges = original.mixer.edges.map(edge => damage === 'send-and-route' && edge.id === mainRouteId ? { ...edge, level: -1 } : edge);
		if (damage === 'dangling-route') {
			const route = original.mixer.edges.find(edge => edge.id === 'send:track:voice:mixer-node:verb');
			assert.ok(route);
			edges.push({ ...route, id: 'dangling-send', source: { kind: 'track', id: 'unavailable-track' } });
		}
		const effects = strip.effects.map((effect, index) => index === damagedSlot ? { ...effect, id: '' } : effect);
		const damaged = damage === 'unrelated-metadata' ? { ...original, metadata: { damaged: true } }
			: { ...original, mixer: { ...original.mixer, edges, [field]: [{ ...strip, effects }] } };
		assert.throws(() => validateSoundscaperProject(damaged));
		store.memory.projects.set(original.id, damaged);
		const inspection = await inspectSoundscaperProjectRecovery(store, original.id);
		assert.equal(inspection.candidates[0]?.status, 'repairable');
		const repaired = await createSoundscaperProjectRecoveryCopy(store, inspection, 0);
		assert.ok(validateSoundscaperProject(repaired.project));
		assert.deepEqual(repaired.project.sources, original.sources);
		assert.deepEqual(repaired.project.clips, original.clips);
		assert.deepEqual(await store.loadProject(repaired.project.id), repaired.project);
		assert.deepEqual(store.memory.projects.get(original.id), damaged);
		const omissions = repaired.changes.filter(change => change.reasonCode === 'effect-removed');
		if (damage === 'dangling-route') {
			assert.deepEqual(repaired.project.mixer, base.mixer);
			assert.deepEqual(repaired.project.automationLanes, []);
			assert.deepEqual(omissions, []);
			return;
		}
		assert.deepEqual(repaired.project.mixer, damage === 'unrelated-metadata' ? original.mixer
			: { ...original.mixer, [field]: [{ ...strip, effects: healthy }] });
		assert.deepEqual(repaired.project.automationLanes, original.automationLanes);
		assert.deepEqual(omissions.map(change => change.path), damage === 'unrelated-metadata' ? [] : [path]);
		assert.ok(omissions.every(change => change.reason.includes(change.path)));
		if (damage === 'send-and-route') {
			const routeIndex = edges.findIndex(edge => edge.id === mainRouteId);
			assert.ok(repaired.changes.some(change => change.path === `mixer.edges[${routeIndex}].level` && change.reasonCode === 'data-reset'));
		}
	});
}

void test('Recover Copy reuses mixer rack lookup and effect inventories across damaged lanes', async context => {
	const { store, original } = await fixture(context);
	const extraSends = Array.from({ length: 64 }, (_, index) => ({ ...original.mixer.sends[0],
		id: `unused-send-${index}`, name: `Send ${index}`, effects: [],
	}));
	const extraCues = Array.from({ length: 64 }, (_, index) => ({ ...original.mixer.sends[0],
		id: `unused-cue-${index}`, name: `Cue ${index}`, effects: [],
	}));
	const assignments = [...extraSends, ...extraCues].map((strip): MixerEdgeV21 => ({
		id: `${strip.id}:master`, kind: 'assignment', source: { kind: 'mixer-node', id: strip.id },
		destination: { kind: 'master' }, position: 'post-fader', level: 1, enabled: true, channelMap: [0, 1],
	}));
	const project = createSoundscaperProject({ ...original, mixer: { ...original.mixer,
		sends: [...original.mixer.sends, ...extraSends], cues: extraCues, edges: [...original.mixer.edges, ...assignments],
	}, automationLanes: [original.automationLanes[0], ...['stems', 'verb'].flatMap(id => [
		{ parameterId: 'threshold', start: -18, end: -9 }, { parameterId: 'ratio', start: 2, end: 3 },
	].map(({ parameterId, start, end }) => ({
		id: `${id}-${parameterId}`, address: { kind: 'effect', strip: { kind: 'mixer-node', id },
		effectId: `${id}-compressor`, parameterId }, timebase: 'absolute-samples',
		points: [{ id: `${id}-${parameterId}-start`, position: 0, value: start },
			{ id: `${id}-${parameterId}-end`, position: 4, value: end }],
		segments: [{ kind: 'linear' }],
	})))] });
	const damaged = { ...project, automationLanes: project.automationLanes.map((lane, index) =>
		index === 0 ? lane : { ...lane, segments: [{ kind: 'damaged' }] }) };
	store.memory.projects.set(project.id, damaged);
	const originalIterator = Object.getOwnPropertyDescriptor(Array.prototype, Symbol.iterator)!;
	const iterator = Array.prototype[Symbol.iterator];
	let unrelatedRows = 0;
	let descriptorInventories = 0;
	const freeze = Object.freeze;
	const observed = context.mock.method(Object, 'freeze', <Value>(value: Value) => {
		if (value && typeof value === 'object' && 'descriptors' in value && 'revisionInputs' in value
			&& new Error().stack?.includes('at recoveryParameterDescriptor')) descriptorInventories++;
		return freeze(value);
	});
	Object.defineProperty(Array.prototype, Symbol.iterator, { ...originalIterator, value(this: readonly unknown[]) {
		const last = this.at(-1);
		if (last && typeof last === 'object' && 'id' in last && (last.id === 'unused-send-63' || last.id === 'unused-cue-63')
			&& new Error().stack?.includes('recoveryParameterDescriptor')) unrelatedRows += 64;
		return iterator.call(this);
	} });
	const restored = await (async () => {
		try {
			const inspection = await inspectSoundscaperProjectRecovery(store, project.id);
			assert.equal(inspection.candidates[0]?.status, 'repairable');
			return await createSoundscaperProjectRecoveryCopy(store, inspection, 0);
		} finally {
			observed.mock.restore();
			Object.defineProperty(Array.prototype, Symbol.iterator, originalIterator);
		}
	})();
	assert.deepEqual(restored.project.automationLanes, project.automationLanes);
	assert.deepEqual(restored.project.mixer, project.mixer);
	assert.deepEqual(await store.loadProject(restored.project.id), restored.project);
	assert.deepEqual(store.memory.projects.get(project.id), damaged);
	assert.deepEqual(restored.changes.filter(change => change.path.startsWith('automationLanes')).map(change => change.path),
		[1, 2, 3, 4].map(index => `automationLanes[${index}].segments[0]`));
	const restoredSource = restored.project.sources[0];
	assert.ok(restoredSource?.kind === 'audio');
	assert.deepEqual(await readCustodyPcm(store, restoredSource),
		[Float32Array.of(0.25, 0.375, 0, 0), Float32Array.of(0.75, 0.5, 0, 0)]);
	assert.equal(unrelatedRows, 256);
	assert.equal(descriptorInventories, 4, 'each effect needs one inventory during inspection and one during recovery');
});

async function fixture(context: TestContext) {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => store.close());
	const source = createAudioSource({ id: 'recording', frameCount: 4, sampleRate: 48_000, channelCount: 2 });
	const clip = createAudioClip({ id: 'voice-clip', sourceId: source.id, durationFrames: 4 });
	const track = createAudioTrack({ id: 'voice', clipIds: [clip.id] });
	const writer = await store.beginSourceWrite(source.storageKey, source);
	await writer.write([Float32Array.of(0.25, 0.375, 0, 0), Float32Array.of(0.75, 0.5, 0, 0)]);
	await writer.commit();
	const base = createSoundscaperProject({ id: 'recover-mixer-racks', sources: [source], clips: [clip], tracks: [track] });
	const routed = applySoundscaperProjectCommand(base, { type: 'batch', commands: [
		{ type: 'mixer/bus-add', busType: 'group', bus: { id: 'stems', name: 'Stems' } },
		{ type: 'mixer/bus-add', busType: 'send', bus: { id: 'verb', name: 'Verb' } },
		{ type: 'mixer/route-update', trackId: 'voice', changes: { groupId: 'stems', sends: { verb: 0.375 } } },
	] });
	const rack = (id: string) => [
		{ id: `${id}-guard`, type: 'gate', enabled: true, params: {} },
		{ id: `${id}-eq`, type: 'eq', enabled: true, params: { outputGain: 3 } },
		createEffect('compressor', { id: `${id}-compressor`, params: { threshold: -18 } }),
	];
	const original = createSoundscaperProject({ ...routed, mixer: { ...routed.mixer,
		groups: routed.mixer.groups.map(group => ({ ...group, gain: 0.625, effects: rack(group.id) })),
		sends: routed.mixer.sends.map(send => ({ ...send, effects: rack(send.id) })),
	}, automationLanes: [
		{ id: 'stems-fade', address: { kind: 'strip', strip: { kind: 'mixer-node', id: 'stems' }, parameterId: 'gain' },
			timebase: 'absolute-samples', points: [{ id: 'fade-start', position: 0, value: 0.625 }], segments: [] },
		{ id: 'verb-threshold', address: { kind: 'effect', strip: { kind: 'mixer-node', id: 'verb' }, effectId: 'verb-compressor', parameterId: 'threshold' },
			timebase: 'absolute-samples', points: [{ id: 'threshold-start', position: 0, value: -18 }], segments: [] },
	] });
	await store.saveProject(original);
	return { store, base, original };
}
