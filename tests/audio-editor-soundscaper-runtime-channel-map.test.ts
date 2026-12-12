/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { OfflineAudioContext } from 'node-web-audio-api';
import { buildProjectGraphV21 } from '../src/common/editor/engine/project-graph-v21.ts';
import type { EngineProject } from '../src/common/editor/engine/types.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperPlaybackProjectService } from '../src/soundscaper/editor-project-playback.ts';
import { createSoundscaperProject, type SoundscaperProject } from '../src/soundscaper/editor-project.ts';

const SAMPLE_RATE = 48_000;
const FRAMES = 256;
const EDGE_ID = 'authored-voice-order';
const AUTHORED_MAP = [1, 0, 3, 2, 5, 4];

void test('Soundscaper playback and delivery silence unavailable custom route channels without changing the saved map', async () => {
	const wide = wideProject();
	const narrow = applySoundscaperProjectCommand(wide, { type: 'batch', commands: [
		{ type: 'source/add', source: createAudioSource({ id: 'mono', frameCount: FRAMES, channelCount: 1 }) },
		{ type: 'clip/replace-source', clipId: 'voice-clip', sourceId: 'mono' },
	] });
	const service = createSoundscaperPlaybackProjectService();
	const widePlayback = service.projectForPlayback(wide).project;
	assert.equal(widePlayback, wide, 'unchanged routing reuses the admitted project');
	assert.deepEqual(await renderVoice(widePlayback, [0.125, 0.25, 0.375, 0.5, 0.625, 0.75]),
		[0.25, 0.125, 0.5, 0.375, 0.75, 0.625]);

	for (const project of [
		service.projectForPlayback(narrow).project,
		service.projectForAudioRenderedFallbackDelivery(narrow).project,
		service.projectForVideoRenderedFallbackDelivery(narrow).project,
	]) {
		assert.deepEqual(await renderVoice(project, [0.5]), [0, 0.5, 0, 0, 0, 0]);
		assert.deepEqual(await renderVoice(project, [0.5], false), [0, 0.5, 0, 0, 0, 0]);
		assert.deepEqual(project.mixer.edges.find(edge => edge.id === EDGE_ID)?.channelMap, [-1, 0, -1, -1, -1, -1]);
	}
	assert.deepEqual(narrow.mixer.edges.find(edge => edge.id === EDGE_ID)?.channelMap, AUTHORED_MAP);
	const widened = applySoundscaperProjectCommand(narrow, { type: 'clip/replace-source', clipId: 'voice-clip', sourceId: 'surround' });
	assert.equal(service.projectForPlayback(widened).project, widened);
	assert.deepEqual(widened.mixer.edges.find(edge => edge.id === EDGE_ID)?.channelMap, AUTHORED_MAP);
});

function wideProject(): SoundscaperProject {
	const base = createSoundscaperProject({
		id: 'runtime-custom-map', masterChannels: 6, sampleRate: SAMPLE_RATE,
		sources: [createAudioSource({ id: 'surround', frameCount: FRAMES, channelCount: 6 })],
		clips: [createAudioClip({ id: 'voice-clip', sourceId: 'surround', durationFrames: FRAMES })],
		tracks: [createAudioTrack({ id: 'voice', pan: 1, clipIds: ['voice-clip'] })],
	});
	return applySoundscaperProjectCommand(base, {
		type: 'mixer-graph/set', expected: { ...base.mixer },
		mixer: { ...base.mixer, edges: base.mixer.edges.map(edge => edge.source.kind === 'track'
			? { ...edge, id: EDGE_ID, channelMap: AUTHORED_MAP } : edge) },
	});
}

async function renderVoice(project: SoundscaperProject, values: readonly number[], includeTrackPan = true): Promise<number[]> {
	const context = new OfflineAudioContext(project.masterChannels, FRAMES, SAMPLE_RATE);
	const graph = buildProjectGraphV21(context as unknown as BaseAudioContext, context.destination as unknown as AudioNode,
		project as unknown as EngineProject, { metering: false, includeTrackPan });
	const input = graph.trackInputs.get('voice');
	assert.ok(input);
	const source = context.createBufferSource();
	const buffer = context.createBuffer(values.length, FRAMES, SAMPLE_RATE);
	for (const [channel, value] of values.entries()) buffer.getChannelData(channel).fill(value);
	source.buffer = buffer;
	(source as unknown as AudioBufferSourceNode).connect(input);
	source.start();
	const rendered = await context.startRendering();
	return Array.from({ length: project.masterChannels }, (_, index) => rendered.getChannelData(index)[FRAMES - 1]!);
}
