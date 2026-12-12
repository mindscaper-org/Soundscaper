/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createEffect } from '../src/common/editor/effects.js';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProjectRecoveryCopy, inspectSoundscaperProjectRecovery } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';

for (const damage of ['unrelated-metadata', 'groups', 'sends', 'send-and-route', 'dangling-route'] as const) {
	void test(`mixer rack recovery preserves the intact authoring graph through ${damage}`, async context => {
		const { store, base, original } = await fixture(context);
		const field = damage === 'groups' ? 'groups' : 'sends';
		const damagedSlot = damage === 'groups' ? 1 : 0;
		const path = `mixer.${field}[0].effects[${String(damagedSlot)}]`;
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
			assert.ok(repaired.changes.some(change => change.path === `mixer.edges[${String(routeIndex)}].level` && change.reasonCode === 'data-reset'));
		}
	});
}

async function fixture(context: TestContext) {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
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
