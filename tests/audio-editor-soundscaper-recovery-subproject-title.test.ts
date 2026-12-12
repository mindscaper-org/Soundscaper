/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createStoredSubprojectActions, type SubprojectDocument } from '../src/common/editor/controller/document/subproject-actions.ts';
import type { EngineChunkSource } from '../src/common/editor/engine/types.ts';
import { projectForRuntimeConsumers } from '../src/common/editor/project-current-runtime.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { readSubprojectLinks } from '../src/common/editor/subprojects.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProjectRecoveryActions } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';

for (const damage of ['unrelated-track', 'missing-title', 'long-title', 'invalid-digest', 'invalid-geometry', 'duplicate-source'] as const) {
	void test(`A recovered parent follows its saved child after ${damage}`, async context => {
		const store = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await store.close(); });
		const dialoguePcm = Float32Array.of(0.25, -0.5, 0.75, -0);
		const musicPcm = Float32Array.of(0.375, -0.25, 0.125, -0.75);
		const loadSamples = async (storageKey: string): Promise<Float32Array[]> => {
			const chunks: Float32Array[] = [];
			for await (const chunk of store.readSourceChunks(storageKey)) chunks.push(chunk.channels[0]!);
			return chunks;
		};
		const saveChild = async (id: string, title: string, samples: Float32Array) => {
			const source = createAudioSource({ id: `${id}-input`, frameCount: samples.length, sampleRate: 48_000, channelCount: 1 });
			const clip = createAudioClip({ id: `${id}-clip`, sourceId: source.id, durationFrames: samples.length });
			const child = createSoundscaperProject({ id, title, sampleRate: 48_000, masterChannels: 1, sources: [source],
				tracks: [createAudioTrack({ id: `${id}-track`, clipIds: [clip.id] })], clips: [clip] });
			const writer = await store.beginSourceWrite(source.storageKey, source);
			await writer.write([samples]);
			await writer.commit();
			await store.saveProject(child);
			return child;
		};
		const dialogueTitle = damage === 'long-title' ? 'Dialogue '.repeat(39).trimEnd() : 'Dialogue scene';
		const dialogueChild = await saveChild('dialogue', dialogueTitle, dialoguePcm);
		const musicChild = await saveChild('music', 'Music scene', musicPcm);
		let parent = createSoundscaperProject({ id: 'recovery-parent', sampleRate: 48_000, masterChannels: 1 });
		let serial = 0;
		const createId = (prefix: string) => `${prefix}-${String(++serial)}`;
		const loadProject = async (id: string): Promise<SubprojectDocument | null> => {
			const value: unknown = await store.loadProject(id);
			return value && validateSoundscaperProject(value) ? value as unknown as SubprojectDocument : null;
		};
		const makeActions = () => createStoredSubprojectActions({
			getProject: () => parent as unknown as SubprojectDocument, assertWritable() {}, getLibraryId: () => Promise.resolve('fixture-library'),
			loadProject, listProjects: () => store.listProjects(),
			commit: command => { parent = applySoundscaperProjectCommand(parent, command); },
			createId, openProject: loadProject, prepare: () => Promise.resolve(),
			reportError(error) { throw error; }, wait: () => Promise.resolve(),
			renderer: { store, createId, preflight: () => Promise.resolve(), projectForRuntimeConsumers,
				createEngine() {
					let gain = 0;
					let provider: EngineChunkSource | undefined;
					return { loadProject(project, _buffers, options) {
						gain = Number(project?.master?.gain);
						const id = project?.clips?.[0]?.sourceId;
						assert.equal(typeof id, 'string');
						const providers = options?.chunkSources as ReadonlyMap<string, EngineChunkSource> | undefined;
						provider = providers?.get(String(id));
					}, async renderMixToSink({ sink } = {}) {
						assert.ok(provider && typeof sink === 'function');
						const chunk = await provider.readStorageChunk(0);
						const channels = Array.isArray(chunk) ? chunk as readonly Float32Array[]
							: (chunk as { channels: readonly Float32Array[] }).channels;
						const output = channels.map(channel => channel.map(sample => sample * gain));
						await sink(output, { sampleRate: 48_000 });
						return { sampleRate: 48_000, frameCount: 4, channelCount: 1, chunkCount: 1 };
					}, dispose() {} };
				},
			},
		});
		const initialActions = makeActions();
		await initialActions.add(dialogueChild.id);
		await initialActions.add(musicChild.id);
		const original = parent;
		const [dialogue, music] = readSubprojectLinks(original);
		assert.ok(dialogue && music);
		assert.deepEqual(await loadSamples(dialogue.sourceId), [dialoguePcm]);
		assert.deepEqual(await loadSamples(music.sourceId), [musicPcm]);
		await store.saveProject(original);
		const { title, ...withoutTitle } = dialogue;
		assert.equal(title, dialogueChild.title.slice(0, 256));
		const competing = { ...dialogue, id: 'intact-link' };
		const broken = damage === 'invalid-digest' ? { ...withoutTitle, contentDigest: 'broken' }
			: damage === 'invalid-geometry' ? { ...withoutTitle, frameCount: dialogue.frameCount + 1 } : withoutTitle;
		const damaged = damage === 'unrelated-track' ? { ...original,
			tracks: original.tracks.map((track, index) => index === 0 ? { ...track, gain: -99 } : track) }
			: { ...original, metadata: { ...original.metadata,
				subprojects: [broken, music, ...(damage === 'duplicate-source' ? [competing] : [])] } };
		assert.throws(() => validateSoundscaperProject(damaged));
		store.memory.projects.set(original.id, damaged);
		const recovery = createSoundscaperProjectRecoveryActions(store);
		const inspection = await recovery.inspect(original.id);
		assert.equal(inspection.candidates[0]?.status, 'repairable');
		const { project, changes } = await recovery.recover(inspection, 0);
		const reopened: unknown = await store.loadProject(project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, original.id);
		assert.deepEqual(store.memory.projects.get(original.id), damaged);
		assert.deepEqual(reopened.clips, original.clips);
		assert.deepEqual(await loadSamples(dialogue.sourceId), [dialoguePcm]);
		assert.deepEqual(await loadSamples(music.sourceId), [musicPcm]);
		const restoredLink = damage === 'duplicate-source' ? competing : dialogue;
		const titleReports = changes.filter(({ path }) => path.endsWith('.title'));
		assert.deepEqual(titleReports.map(({ path, reasonCode }) => [path, reasonCode]), damage === 'missing-title' || damage === 'long-title'
			? [['metadata.subprojects[0].title', 'data-reset']] : []);
		parent = reopened;
		const actions = makeActions();
		const updated = applySoundscaperProjectCommand(dialogueChild, { type: 'master/update', changes: { gain: 0.5 } });
		await store.saveProject(updated);
		await actions.refresh();
		await store.saveProject(parent);
		const reopenedAfterRefresh: unknown = await store.loadProject(parent.id);
		assert.ok(validateSoundscaperProject(reopenedAfterRefresh));
		assert.deepEqual(readSubprojectLinks(reopenedAfterRefresh).find(link => link.id === music.id), music);
		const activeClip = reopenedAfterRefresh.clips.find(clip => clip.id === original.clips[0]?.id);
		if (damage === 'invalid-digest' || damage === 'invalid-geometry') {
			assert.deepEqual(readSubprojectLinks(reopened), [music]);
			assert.equal(activeClip?.sourceId, dialogue.sourceId);
			return;
		}
		assert.deepEqual(readSubprojectLinks(reopened), damage === 'duplicate-source' ? [music, competing] : [dialogue, music]);
		const refreshedLink = readSubprojectLinks(reopenedAfterRefresh).find(link => link.id === restoredLink.id);
		assert.ok(refreshedLink && activeClip);
		assert.equal(refreshedLink.projectId, dialogueChild.id);
		assert.equal(refreshedLink.revision, updated.revision);
		assert.notEqual(refreshedLink.sourceId, dialogue.sourceId);
		assert.deepEqual(activeClip, { ...original.clips[0], sourceId: refreshedLink.sourceId });
		assert.deepEqual(await loadSamples(refreshedLink.sourceId), [dialoguePcm.map(sample => sample * 0.5)]);
	});
}
