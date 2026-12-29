/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { BlobReader, BlobWriter, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { digestBytes } from '../src/common/media/bytes.ts';
import { readSoundscaperRecoveryAvailableMediaSources } from '../src/soundscaper/editor-project-recovery-media.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

for (const damage of ['unrelated-track', 'canonical-pcm', 'legacy-wave'] as const) {
	void test(`Scape recovery preserves saved audio identities after ${damage} damage`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const recipient = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); await recipient.close(); });
		const fullPacket = Float32Array.of(-0, -0.5);
		const packets = damage === 'unrelated-track'
			? [...createFixtureArray(64, () => fullPacket), Float32Array.of(0.25)]
			: [fullPacket];
		const samples = Float32Array.from(packets.flatMap(plane => Array.from(plane)));
		const sourceOptions = { frameCount: samples.length, sampleRate: 48_000, channelCount: 1, chunkFrames: fullPacket.length };
		const pcm = new DataView(new ArrayBuffer(packets.length * 4 + samples.byteLength));
		let cursor = 0;
		for (const plane of packets) {
			pcm.setUint32(cursor, plane.length, true);
			cursor += 4;
			for (const sample of plane) { pcm.setFloat32(cursor, sample, true); cursor += 4; }
		}
		const pcmDigest = digestBytes(new Uint8Array(pcm.buffer));
		const wav = encodeWav([samples], { sampleRate: sourceOptions.sampleRate, bitDepth: 32, float: true, dither: false });
		const waveDigest = digestBytes(wav);
		const sources = [
			createAudioSource({ ...sourceOptions, id: 'healthy', contentSha256: pcmDigest }),
			createAudioSource({ ...sourceOptions, id: 'older-undigested' }),
			createAudioSource({ ...sourceOptions, id: 'legacy-wave', mimeType: 'audio/wav',
				contentSha256: waveDigest, byteLength: wav.byteLength, opaqueExtensions: { 'org.soundscaper.local-assistance-audio-v1': {
					version: 1, operation: 'speech-enhancement', slotId: 'enhanced-audio',
					outputClaim: { claimVersion: 1, claimId: '1'.repeat(40), jobId: '2'.repeat(40),
						role: 'enhanced-audio', mediaType: 'audio/wav', byteLength: wav.byteLength, sha256: waveDigest },
				} } }),
			createAudioSource({ ...sourceOptions, id: 'canonical-pcm', contentSha256: pcmDigest }),
		];
		const clips = sources.map(({ id }, index) => createAudioClip({
			id: `${id}-clip`, sourceId: id, durationFrames: samples.length, timelineStartFrame: index * samples.length,
		}));
		const project = createSoundscaperProject({ id: 'saved-audio-identities', sources, clips,
			tracks: [createAudioTrack({ id: 'track', clipIds: clips.map(({ id }) => id) })] });
		for (const source of sources) {
			const writer = await sender.beginSourceWrite(source.storageKey, source);
			for (const plane of packets) await writer.write([plane]);
			await writer.commit();
		}
		const runtime = createSoundscaperScapeNativeRuntime();
		const exported = await runtime.exportScapeProject(project, sender);
		assert.ok(exported.blob);
		const archive = await rewriteArchive(exported.blob, entries => {
			const raw = JSON.parse(decoder.decode(entries.get('project.json'))) as { tracks: { gain: number }[] };
			const manifest = JSON.parse(decoder.decode(entries.get('manifest.json'))) as {
				project: { size: number; sha256: string }; assets: { sourceId: string; entry: string; sha256: string }[];
			};
			raw.tracks[0]!.gain = -999;
			const projectBytes = encoder.encode(JSON.stringify(raw));
			Object.assign(manifest.project, { size: projectBytes.length, sha256: digestBytes(projectBytes) });
			entries.set('project.json', projectBytes);
			if (damage !== 'unrelated-track') {
				const asset = manifest.assets.find(({ sourceId }) => sourceId === damage);
				assert.ok(asset);
				const bytes = entries.get(asset.entry);
				assert.ok(bytes);
				new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setFloat32(4, -0.75, true);
				asset.sha256 = digestBytes(bytes);
			}
			entries.set('manifest.json', encoder.encode(JSON.stringify(manifest)));
		});
		const recovered = await runtime.importScapeProject(archive, recipient, { recover: true });
		const reopened: unknown = await recipient.loadProject(recovered.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.equal(reopened.tracks[0]?.gain, 1);
		const expected = sources.filter(({ id }) => id !== damage);
		assert.deepEqual(reopened.sources, expected);
		assert.deepEqual(reopened.clips, clips.filter(({ sourceId }) => sourceId !== damage));
		const dataView = globalThis.DataView;
		let packetHeaders = 0;
		globalThis.DataView = new Proxy(dataView, {
			construct(target, args, newTarget) {
				if (args.length === 1 && args[0] instanceof ArrayBuffer && args[0].byteLength === 4) packetHeaders += 1;
				return Reflect.construct(target, args, newTarget) as DataView;
			},
		});
		try { assert.deepEqual(await readSoundscaperRecoveryAvailableMediaSources(recipient, reopened), new Set(expected.map(({ id }) => id))); }
		finally { globalThis.DataView = dataView; }
		if (damage === 'unrelated-track') assert.ok(packetHeaders <= 4, `${String(packetHeaders)} four-byte header views created`);
		for (const source of expected) {
			const chunks: (readonly Float32Array[])[] = [];
			for await (const { channels } of recipient.readSourceChunks(source.storageKey)) chunks.push(channels);
			assert.deepEqual(chunks, packets.map(plane => [plane]));
		}
		const omissions = recovered.recoveryChanges?.filter(({ reasonCode }: ProjectRecoveryChange) =>
			reasonCode === 'media-unavailable' || reasonCode === 'clip-media-unavailable');
		const slot = sources.findIndex(({ id }) => id === damage);
		assert.deepEqual(omissions?.map(({ path, reasonCode }: ProjectRecoveryChange) => [path, reasonCode]), slot < 0 ? [] : [
			[`sources[${String(slot)}]`, 'media-unavailable'], [`clips[${String(slot)}]`, 'clip-media-unavailable'],
		]);
		if (slot >= 0) assert.equal(await recipient.getSourceMetadata(damage), null);
	});
}

async function rewriteArchive(input: Blob, damage: (entries: Map<string, Uint8Array>) => void): Promise<Blob> {
	const reader = new ZipReader(new BlobReader(input));
	const entries = new Map<string, Uint8Array>();
	try {
		for (const entry of await reader.getEntries()) {
			if (!entry.directory) entries.set(entry.filename, await entry.getData(new Uint8ArrayWriter()));
		}
	} finally { await reader.close(); }
	damage(entries);
	const writer = new ZipWriter(new BlobWriter(), { level: 0 });
	for (const [name, bytes] of entries) await writer.add(name, new Uint8ArrayReader(bytes));
	return writer.close();
}
