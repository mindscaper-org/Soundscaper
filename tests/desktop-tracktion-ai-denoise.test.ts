/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createTracktionAiDenoiseInstance } from '../desktop/tracktion-ai-denoise.ts';
import { createTracktionOfflineRender } from '../desktop/tracktion-offline-effects.ts';
import type { TracktionCommand, TracktionReply } from '../desktop/tracktion-peer-contract.ts';
import { TracktionProjectService } from '../desktop/tracktion-project-service.ts';
import { AI_DENOISE_HOP, type AiDenoiseBlock } from '../src/common/editor/first-party-effects/ai-denoise/contract.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readTracktionLiveEdit } from '../src/soundscaper/tracktion-editor-edit.ts';
import { writeTracktionPlaybackPcm } from '../src/soundscaper/tracktion-playback-pcm.ts';
import { createScapeArchiveByteSource } from '../src/common/scape/archive-byte-source.ts';

function fakeDenoiser() {
	let sequence = 0;
	let previous: Float32Array[] | undefined;
	let resets = 0;
	let closed = false;
	return {
		async process(block: AiDenoiseBlock) {
			assert.equal(block.sequence, sequence++);
			const prior = previous;
			previous = block.input.map(plane => plane.map(sample => sample * .5));
			for (const [index, output] of block.output.entries()) if (prior) output.set(prior[index]!);
			return structuredClone({ ...block, outputFrames: prior ? AI_DENOISE_HOP : 0 });
		},
		async reset() { sequence = 0; previous = undefined; resets++; },
		async close() { closed = true; },
		get resets() { return resets; },
		get closed() { return closed; },
	};
}

for (const [rate, width] of [[48_000, 2], [44_100, 1], [96_000, 2], [8_000, 1]] as const) {
	test(`Tracktion AI Denoise owns aligned ${width}-channel model audio at ${rate} Hz`, async () => {
		const denoiser = fakeDenoiser();
		const instance = createTracktionAiDenoiseInstance(denoiser, rate, width);
		const run = async (polarity: number) => {
			const totalFrames = Math.ceil(rate * .22);
			let error = 0;
			for (let start = 0; start < totalFrames; start += 91) {
				const frames = Math.min(91, totalFrames - start);
				const input = [new Float32Array(frames).fill(.5 * polarity), new Float32Array(frames).fill(-.25 * polarity)] as const;
				const output = [new Float32Array(frames), new Float32Array(frames)] as const;
				await instance.process(input, output);
				for (const [channel, samples] of output.entries()) {
					const amplitude = width === 1 || channel === 0 ? .25 : -.125;
					for (const [offset, sample] of samples.entries()) {
						const sourceFrame = start + offset - instance.latencyFrames;
						if (sourceFrame < 0) assert.equal(sample, 0);
						if (sourceFrame >= rate * .01) error = Math.max(error, Math.abs(sample - polarity * amplitude));
					}
				}
			}
			assert.ok(error < .0001, `compensated output error was ${error}`);
		};
		await run(1);
		await instance.reset();
		assert.equal(denoiser.resets, 1);
		await run(-1);
		await instance.close();
		assert.equal(denoiser.closed, true);
	});
}

test('a malformed utility response fails the Tracktion insert', async () => {
	const denoiser = fakeDenoiser();
	const instance = createTracktionAiDenoiseInstance({ ...denoiser, async process() { return { type: 'block' }; } }, 48_000, 1);
	const block = [new Float32Array(128), new Float32Array(128)] as const;
	for (let index = 0; index < 3; index++) await instance.process(block, block);
	await assert.rejects(instance.process(block, block), /reply/);
	await instance.close();
});

test('only desktop Tracktion projection admits an active denoising rack', () => {
	const projects = [true, false].map(enabled => createSoundscaperProject({
		sampleRate: 48_000,
		sources: [{ id: 'source', channelCount: 1, frameCount: 48_000 }],
		tracks: [{ id: 'track', clipIds: ['clip'] }],
		clips: [{ id: 'clip', sourceId: 'source', durationFrames: 48_000, effects: [
			{ id: 'denoise', type: 'ai-denoise', params: {}, enabled },
		] }],
	}));
	assert.equal(readTracktionLiveEdit(projects[0]), null);
	const active = readTracktionLiveEdit(projects[0], { desktopHosted: true });
	assert.match(active?.liveEdit.xml ?? '', /type="soundscaperAiDenoise"[^<>]* soundscaperDenoiseChannels="1"/u);
	const bypassed = readTracktionLiveEdit(projects[1]);
	assert.ok(bypassed);
	assert.doesNotMatch(bypassed.liveEdit.xml, /soundscaperAiDenoise/u);
});

test('the Tracktion peer receives only the authorized denoising session by its own operation', async () => {
	const denoiser = fakeDenoiser();
	const service = createTracktionOfflineRender(undefined, undefined, 'playback', async (channels, rate) => {
		assert.equal(channels, 1);
		assert.equal(rate, 44_100);
		return createTracktionAiDenoiseInstance(denoiser, rate, channels);
	});
	const common = { kind: 'offlineEffect', instance: 1 };
	const grant = { ...common, operation: 'openAiDenoise', sequence: 1, channelCount: 1, sampleRate: 44_100, maximumFrames: 128 };
	const opened = await service.respond(grant);
	assert.deepEqual(opened, { kind: 'offlineEffectReply', sequence: 1, ok: true,
		value: createTracktionAiDenoiseInstance(denoiser, 44_100, 1).latencyFrames });
	assert.deepEqual(await service.respond({ ...common, operation: 'resetAiDenoise', sequence: 2 }),
		{ kind: 'offlineEffectReply', sequence: 2, ok: true, value: true });
	assert.equal(denoiser.resets, 1);
	await service.dispose();
	assert.equal(denoiser.closed, true);
	const denied = createTracktionOfflineRender();
	assert.deepEqual(await denied.respond(grant), { kind: 'offlineEffectReply', sequence: 1, ok: false, value: null });
	await denied.dispose();
});

test('Tracktion keeps the warmed model when the playback graph needs a second start attempt', async (context) => {
	const root = await mkdtemp(join(tmpdir(), 'tracktion-denoise-start-'));
	const owner = {};
	const project = createSoundscaperProject({ sampleRate: 48_000,
		sources: [{ id: 'source', channelCount: 1, frameCount: 480 }],
		tracks: [{ id: 'track', clipIds: ['clip'] }],
		clips: [{ id: 'clip', sourceId: 'source', durationFrames: 480,
			effects: [{ id: 'denoise', type: 'ai-denoise', params: {}, enabled: true }] }],
	});
	const parts: Uint8Array[] = [];
	await writeTracktionPlaybackPcm(project, { async *readSourceChunks() {
		yield { index: 0, frames: 480, channels: [new Float32Array(480)] };
	} }, async () => async bytes => { parts.push(bytes); });
	const bytes = Buffer.concat(parts);
	const archive = createScapeArchiveByteSource({ size: bytes.length, read: ({ offset, length }) => bytes.subarray(offset, offset + length) });
	const commands: string[] = [];
	let startCount = 0;
	const service = new TracktionProjectService({
		scratchRoot: root, isOwnerCurrent: candidate => candidate === owner,
		chooseCreateDirectory: async () => null, chooseOpenProject: async () => null,
		chooseWave: async () => null, chooseExport: async () => null,
		startPeer: async () => ({
			async request<Command extends TracktionCommand>(command: Command): Promise<TracktionReply<Command>> {
				commands.push(command.kind);
				const reply = command.kind === 'project' ? { revision: 0, sampleRate: 48_000, tracks: [] }
					: command.kind === 'preparePlaybackEffects' ? true : { playing: command.kind === 'play' && ++startCount >= 2 };
				return reply as unknown as TracktionReply<Command>;
			},
			async close() {},
		}),
	});
	context.after(async () => { await service.dispose(); await rm(root, { force: true, recursive: true }); });
	const { sessionId } = await service.openPlayback(owner, archive, { playbackRate: 1, pcm: true }, new AbortController().signal);
	const play = { kind: 'play', sessionId, frame: 0 } as const;
	await service.request(owner, { kind: 'prepareHostedOutput', sessionId, sampleRate: 48_000 });
	assert.deepEqual(await service.request(owner, play), { playing: false });
	assert.deepEqual(await service.request(owner, play), { playing: true });
	assert.deepEqual(await service.request(owner, { kind: 'stop', sessionId }), { playing: false });
	assert.deepEqual(await service.request(owner, play), { playing: true });
	assert.deepEqual(commands, ['project', 'prepareHostedOutput', 'preparePlaybackEffects', 'transportStatus', 'play', 'play', 'stop',
		'preparePlaybackEffects', 'play']);
});
