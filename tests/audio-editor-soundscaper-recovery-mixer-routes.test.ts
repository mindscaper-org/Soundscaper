/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProjectRecoveryCopy, inspectSoundscaperProjectRecovery } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';

const DIALOGUE = 'assignment:track:dialogue:master';
const MUSIC = 'assignment:track:music:master';

for (const damage of ['unrelated-metadata', 'other-route-level'] as const) {
	void test(`recovery preserves a healthy authored mixer assignment through ${damage}`, async context => {
		const { store, original, dialogue, music } = await fixture(context);
		const damaged = damage === 'other-route-level'
			? { ...original, mixer: { ...original.mixer, edges: original.mixer.edges.map(edge => edge.id === MUSIC ? { ...edge, level: -1 } : edge) } }
			: { ...original, metadata: { damaged: true } };
		const repaired = await recover(store, damaged);
		assert.deepEqual(repaired.project.sources, original.sources);
		assert.deepEqual(repaired.project.clips, original.clips);
		assert.deepEqual(repaired.project.mixer.edges.find(edge => edge.id === DIALOGUE), dialogue);
		assert.deepEqual(repaired.project.mixer.edges.find(edge => edge.id === MUSIC),
			damage === 'other-route-level' ? { ...music, level: 1 } : music);
		if (damage === 'other-route-level') {
			const edgeChanges = repaired.changes.filter(change => change.path.startsWith('mixer.edges'));
			assert.deepEqual(edgeChanges.map(({ path, reasonCode }) => [path, reasonCode]), [['mixer.edges[1].level', 'data-reset']]);
		}
	});
}

for (const conflict of ['duplicate-id', 'dangling-endpoint', 'different-endpoint'] as const) {
	void test(`recovery refuses partial mixer admission when routes have a ${conflict}`, async context => {
		const { store, base, original, dialogue } = await fixture(context);
		const edges = original.mixer.edges.map(edge => edge.id === MUSIC ? { ...edge, level: -1,
			...(conflict === 'different-endpoint' ? { source: { kind: 'track', id: 'dialogue' } } : {}) } : edge);
		if (conflict === 'duplicate-id') edges.push({ ...dialogue, level: 0.875, channelMap: [0, 1] });
		if (conflict === 'dangling-endpoint') edges.push({ ...dialogue, id: 'dangling-route', source: { kind: 'track', id: 'unknown-track' } });
		const repaired = await recover(store, { ...original, mixer: { ...original.mixer, edges } });
		assert.deepEqual(repaired.project.mixer, base.mixer);
		assert.equal(repaired.changes.some(change => change.path.startsWith('mixer.edges')), false);
	});
}

async function fixture(context: TestContext) {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const entries = await Promise.all(['dialogue', 'music'].map(async name => {
		const source = createAudioSource({ id: `${name}-source`, frameCount: 4, sampleRate: 48_000, channelCount: 2 });
		const clip = createAudioClip({ id: `${name}-clip`, sourceId: source.id, durationFrames: 4 });
		const track = createAudioTrack({ id: name, clipIds: [clip.id] });
		const writer = await store.beginSourceWrite(source.storageKey, source);
		await writer.write([Float32Array.of(0.25, 0.375, 0, 0), Float32Array.of(0.75, 0.5, 0, 0)]);
		await writer.commit();
		return { source, clip, track };
	}));
	const base = createSoundscaperProject({ id: 'mixer-recovery-custody', sources: entries.map(entry => entry.source),
		clips: entries.map(entry => entry.clip), tracks: entries.map(entry => entry.track) });
	const edges = base.mixer.edges.map(edge => {
		if (edge.id === DIALOGUE) return { ...edge, level: 0.375, channelMap: [1, 0] };
		if (edge.id === MUSIC) return { ...edge, level: 0.625, channelMap: [0, -1] };
		return edge;
	});
	const original = createSoundscaperProject({ ...base, mixer: { ...base.mixer, edges } });
	const dialogue = original.mixer.edges.find(edge => edge.id === DIALOGUE);
	const music = original.mixer.edges.find(edge => edge.id === MUSIC);
	assert.ok(dialogue && music);
	await store.saveProject(original);
	return { store, base, original, dialogue, music };
}

async function recover(store: ReturnType<typeof createSoundscaperEphemeralProjectStore>, damaged: unknown) {
	const projectId = 'mixer-recovery-custody';
	assert.throws(() => validateSoundscaperProject(damaged));
	store.memory.projects.set(projectId, damaged);
	const inspection = await inspectSoundscaperProjectRecovery(store, projectId);
	assert.equal(inspection.candidates[0]?.status, 'repairable');
	const repaired = await createSoundscaperProjectRecoveryCopy(store, inspection, 0);
	assert.ok(validateSoundscaperProject(repaired.project));
	assert.deepEqual(await store.loadProject(repaired.project.id), repaired.project);
	assert.deepEqual(store.memory.projects.get(projectId), damaged);
	return repaired;
}
