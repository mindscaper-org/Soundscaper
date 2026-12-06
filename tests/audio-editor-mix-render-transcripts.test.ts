/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { controllerSession } from './helpers/soundscaper-controller-session.ts';
import { createAssistanceTranscriptBodyPublicationV1 } from '../src/common/editor/assistance/transcript-body-publication-v1.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createAudioSource } from '../src/common/editor/project-media-factory.ts';
import { audioBuffer } from './helpers/mix-render-fixtures.js';
import { createImportedAudioContentIdentityWriter } from '../src/common/editor/controller/import/imported-audio-content-identity.ts';
import type { EnginePublicApi } from '../src/common/editor/engine/public-api.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createTranscriptEditingActions } from '../src/common/editor/controller/composition/internal/transcript-editing-actions.ts';

const sampleRate = 48_000;
const frames = 800;
const chunkFrames = 65_536;
const origin = 3_000;

async function fixture(context: TestContext, streamed: boolean, firstSourceStart = 200) {
	const renderOptions = {
		mixRenderMemoryLimitBytes: streamed ? 0 : undefined,
		renderSnapshot: async (_project: unknown, { startFrame, endFrame }: { startFrame: number; endFrame: number }) => {
			assert.equal(streamed, false);
			return audioBuffer([new Float32Array(endFrame - startFrame)], sampleRate);
		},
		engineFactory: () => ({
			setSourceResolver() {},
			setChunkSources() {},
			loadProject() {},
			async renderMixToSink({ sink, outputFrames }: {
				sink: { write(channels: Float32Array[]): Promise<void> }; outputFrames: number;
			}) {
				assert.equal(streamed, true);
				await sink.write([new Float32Array(23)]);
				await sink.write([new Float32Array(outputFrames - 23)]);
				return { frameCount: outputFrames, channelCount: 1, sampleRate };
			},
			dispose() {},
		}) as unknown as EnginePublicApi,
	};
	const { controller, store } = await controllerSession(context, renderOptions);
	const sources = [];
	const references = [];
	const tracks = [];
	for (const [index, speaker] of ['Ada', 'Rui'].entries()) {
		const id = `voice-${index}`;
		const source = createAudioSource({ id, storageKey: id, name: speaker, frameCount: frames, sampleRate, channelCount: 1, chunkFrames });
		const writer = createImportedAudioContentIdentityWriter(await store.beginSourceWrite(id, source), chunkFrames);
		await writer.write([new Float32Array(frames).fill(index / 10 + 0.1)]);
		await writer.commit();
		const content = writer.contentIdentity(frames);
		sources.push({ ...source, ...content });
		const assetId = `speech-${index}`;
		const publication = createAssistanceTranscriptBodyPublicationV1({
			assetId,
			model: { modelId: 'whisper', artifactSha256s: ['a'.repeat(64)] },
			recipe: { id: 'speech-recognition', version: 1 },
			selectedMedia: { sampleRate, sourceVideoTimingSha256: null, selectionFence: {
				schemaFamily: 'soundscaper', schemaVersion: 1, revision: 0,
				linkMembershipSha256: 'b'.repeat(64), timingAuthoritySha256: 'c'.repeat(64),
				projectId: 'rendered-speech', sequenceId: 'sequence:primary', occurrenceIds: [`clip-${index}`],
				sourceId: id, sourceSha256: content.contentSha256, sourceStartFrame: 0, sourceEndFrame: 450,
			} },
			review: { kind: 'transcript', language: 'en', segments: [{
				startSeconds: 100 / sampleRate, endSeconds: 450 / sampleRate, speaker, text: `Cut ${speaker}`,
				words: [
					{ startSeconds: 100 / sampleRate, endSeconds: 160 / sampleRate, text: 'Cut', confidence: 0.5 },
					{ startSeconds: 200 / sampleRate, endSeconds: 450 / sampleRate, text: speaker, confidence: 0.75 },
				],
			}] },
		});
		const { body } = publication.reference;
		await store.writeMediaAsset(body.storageKey, new Blob([publication.bytes]), {
			kind: 'assistance-transcript', encoding: 'canonical-json-v1', mimeType: body.mimeType,
		});
		references.push(publication.reference);
		tracks.push({ type: 'audio' as const, id: `track-${index}`, name: speaker, clipIds: [`clip-${index}`] },
			{ type: 'label' as const, id: `labels-${index}`, name: `Transcript ${speaker}`, labels: [], opaqueExtensions: {
				'org.soundscaper.assistance-transcript-v1': { schemaVersion: 1, assetId },
			} });
	}
	const project = createSoundscaperProject({ id: 'rendered-speech', sampleRate, sources,
		assistanceAssets: references, tracks, clips: sources.map((source, index) => ({
			id: `clip-${index}`, sourceId: source.id, timelineStartFrame: origin + index * 40,
			sourceStartFrame: index === 0 ? firstSourceStart : 200, sourceDurationFrames: 200, durationFrames: 200,
		})) });
	await controller.actions.project.open(project);
	controller.actions.timeline.setSelection(origin, origin + 240, { trackIds: ['track-0', 'track-1'] });
	return { controller, store, project };
}

for (const streamed of [false, true]) {
	test(`Mix and Render preserves overlapping transcripts in a ${streamed ? 'streamed' : 'buffered'} source`, async context => {
		const { controller, project, store } = await fixture(context, streamed);
		const before = await controller.actions.transcript.read(project.id);
		assert.deepEqual(before.words.map(word => word.text), ['Ada', 'Rui']);

		const result = await controller.actions.track.mixAndRender({ mixDown: true, renderEffects: false, replaceOriginals: true });
		assert.ok(result);
		const after = await controller.actions.transcript.read(project.id);
		assert.deepEqual(after.words.map(({ clipId, text, speaker, startFrame, endFrame }) =>
			[clipId, text, speaker, startFrame, endFrame]), [
			[result.clipId, 'Ada', 'Ada', origin, origin + 200],
			[result.clipId, 'Rui', 'Rui', origin + 40, origin + 240],
		]);
		assert.deepEqual(after.targets, []);
		const rendered = clipboardProject(controller.project);
		const source = rendered.sources.find(candidate => candidate.id === result.sourceId);
		const references = rendered.assistanceAssets.filter(reference => reference.sourceId === result.sourceId);
		assert.equal(references.length, 2);
		assert.ok(references.every(reference => reference.sourceSha256 === source?.contentSha256));
		const archive = createSoundscaperScapeNativeRuntime();
		const exported = await archive.exportScapeProject(rendered, store);
		assert.ok(exported.blob);
		const recipient = createSoundscaperProjectStore({ indexedDB: createInstrumentedIndexedDB(), preferOpfs: false });
		context.after(async () => { await recipient.close(); });
		const reopened = await archive.importScapeProject(exported.blob, recipient);
		assert.equal(reopened.readOnly, false);
		const transcripts = createTranscriptEditingActions({
			getProject: () => reopened.project, store: recipient, state: {}, commit: () => assert.fail(),
		});
		assert.deepEqual((await transcripts.read(project.id)).words, after.words);

		controller.actions.edit.undo();
		assert.deepEqual((await controller.actions.transcript.read(project.id)).words, before.words);
		controller.actions.edit.redo();
		assert.deepEqual((await controller.actions.transcript.read(project.id)).words, after.words);
		const repeated = await controller.actions.track.mixAndRender({ mixDown: true, renderEffects: false, replaceOriginals: true });
		assert.ok(repeated);
		const repeatedWords = (await controller.actions.transcript.read(project.id)).words;
		assert.deepEqual(repeatedWords.map(({ clipId, text, startFrame, endFrame }) => [clipId, text, startFrame, endFrame]), [
			[repeated.clipId, 'Ada', origin, origin + 200],
			[repeated.clipId, 'Rui', origin + 40, origin + 240],
		]);
	});
}

test('individual renders publish all new transcript sources in one undoable edit', async context => {
	const { controller, project } = await fixture(context, false);
	const before = await controller.actions.transcript.read(project.id);
	const result = await controller.actions.track.mixAndRender({ mixDown: false, renderEffects: true, replaceOriginals: false });
	assert.ok(result);
	const after = await controller.actions.transcript.read(project.id);
	assert.deepEqual(after.words.filter(word => word.clipId.startsWith('rendered-clip'))
		.map(({ text, startFrame, endFrame }) => [text, startFrame, endFrame]), [
		['Ada', origin, origin + 200], ['Rui', origin + 40, origin + 240],
	]);
	assert.equal(after.words.length, 4);
	controller.actions.edit.undo();
	assert.deepEqual((await controller.actions.transcript.read(project.id)).words, before.words);
});

test('a transcript write failure rolls back the staged mix and any previously written transcript', async context => {
	const { controller, project, store } = await fixture(context, true);
	const baseline = clipboardProject(controller.project);
	const sourceIds = (await store.listSources()).map(source => source.id).sort();
	const beginWrite = store.beginMediaAssetWrite.bind(store);
	const keys: string[] = [];
	store.beginMediaAssetWrite = async (id, metadata, options) => {
		keys.push(id);
		if (keys.length > 1) throw new Error('Transcript write failed.');
		return beginWrite(id, metadata, options);
	};
	await assert.rejects(controller.actions.track.mixAndRender({ mixDown: true, renderEffects: false, replaceOriginals: true }),
		/Transcript write failed/);
	assert.equal(keys.length, 2);
	assert.deepEqual(clipboardProject(controller.project), baseline);
	assert.deepEqual((await store.listSources()).map(source => source.id).sort(), sourceIds);
	assert.equal(await store.getMediaAssetMetadata(keys[0]!), null);
	assert.equal((await controller.actions.transcript.read(project.id)).words.length, 2);
});

test('Mix and Render only reads transcript bodies that intersect the rendered source ranges', async context => {
	const { controller, project, store } = await fixture(context, false, 450);
	const unavailable = project.assistanceAssets[0]!.body.storageKey;
	const loadMediaAsset = store.loadMediaAsset.bind(store);
	store.loadMediaAsset = async (id, options) => id === unavailable ? null : loadMediaAsset(id, options);
	const result = await controller.actions.track.mixAndRender({ mixDown: true, renderEffects: false, replaceOriginals: true });
	assert.ok(result);
	const { words } = await controller.actions.transcript.read(project.id);
	assert.deepEqual(words.map(({ clipId, text }) => [clipId, text]), [[result.clipId, 'Rui']]);
});
