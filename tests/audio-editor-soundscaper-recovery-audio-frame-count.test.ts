/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { unzipSync, zipSync } from 'fflate';
import { attachExternalMedia } from '../src/common/editor/desktop-external-media.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody, independentlyHashPcm } from './helpers/audio-render-custody.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';

for (const damage of ['unrelated-metadata', 'missing-full-packets', 'missing-partial-packet', 'explicit-wrong-count',
	'conflicting-channels', 'bad-header', 'bad-body-digest', 'missing-digest', 'external-descriptor-only',
	'duplicate-source', 'invalid-clip-extent'] as const) {
	void test(`A real Recover Copy keeps authenticated audio extent after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); });
		const fixture = await audioRenderCustody(context);
		const { archive, controller, store } = fixture;
		const sampleRate = 48_000;
		const chunkFrames = 8;
		const frameCount = damage === 'missing-full-packets' ? 24 : 25;
		const pcm = Array.from({ length: 2 }, (_, channel) => Float32Array.from({ length: frameCount },
			(_, index) => index === 0 ? -0 : (index % (channel === 0 ? 13 : 11) - 6) / 8));
		const otherPcm = Float32Array.of(-0, 0.125, -0.5, 0.25, 0.75, -0.5, 0.25, 0, 0.25);
		const original = createAudioSource({ id: 'authored-dialogue', frameCount, chunkFrames, sampleRate, channelCount: pcm.length,
			contentSha256: independentlyHashPcm(pcm, chunkFrames) });
		const external = damage === 'external-descriptor-only';
		const externalWav = external ? encodeWav(pcm, { sampleRate, bitDepth: 32, float: true, dither: false }) : null;
		const dialogue = externalWav ? attachExternalMedia(original, { reference: 'dialogue-original',
			byteLength: externalWav.byteLength, sha256: digestBytes(externalWav) }, 'audio') : original;
		const other = createAudioSource({ id: 'independent-tone', frameCount: otherPcm.length, chunkFrames, sampleRate, channelCount: 1,
			contentSha256: independentlyHashPcm([otherPcm], chunkFrames) });
		for (const [source, channels] of [[dialogue, pcm], [other, [otherPcm]]] as const) {
			const writer = await sender.beginSourceWrite(source.storageKey, source);
			for (let start = 0; start < source.frameCount; start += chunkFrames) {
				await writer.write(channels.map(channel => channel.subarray(start, start + chunkFrames)));
			}
			await writer.commit();
		}
		const voice = createAudioClip({ id: 'voice-line', sourceId: dialogue.id, timelineStartFrame: 16, durationFrames: frameCount });
		const tone = createAudioClip({ id: 'tone', sourceId: other.id, timelineStartFrame: 64, durationFrames: otherPcm.length });
		const project = createSoundscaperProject({ id: 'recover-missing-audio-frame-count', sampleRate,
			sources: [dialogue, other], clips: [voice, tone], tracks: [createAudioTrack({ id: 'voice', clipIds: [voice.id] }),
				createAudioTrack({ id: 'tone-track', clipIds: [tone.id] })],
		});
		const exported = await archive.exportScapeProject(project, sender, { externalMedia: external });
		assert.ok(exported.blob);
		const asset = exported.manifest.assets.find(({ sourceId }) => sourceId === dialogue.id);
		assert.ok(asset);
		assert.equal(asset.encoding === 'external-file-v1', external);
		const damagedPacket = damage === 'bad-header' || damage === 'bad-body-digest' ?
			unzipSync(new Uint8Array(await exported.blob.arrayBuffer()))[asset.entry] : undefined;
		if (damage === 'bad-header' || damage === 'bad-body-digest') assert.ok(damagedPacket);
		if (damagedPacket) {
			if (damage === 'bad-header') new DataView(damagedPacket.buffer, damagedPacket.byteOffset, damagedPacket.byteLength).setUint32(0, 7, true);
			else damagedPacket[4] = damagedPacket[4]! ^ 1;
		}
		const contradictedDigest = damage === 'bad-header' && damagedPacket ? digestBytes(damagedPacket) : null;
		let input = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { sources: Record<string, unknown>[]; clips: Record<string, unknown>[]; metadata: Record<string, unknown> };
			if (damage === 'unrelated-metadata') { raw.metadata.year = 2026; return; }
			const target = raw.sources[0]!;
			if (damage === 'explicit-wrong-count') target.frameCount = frameCount - 1;
			else delete target.frameCount;
			if (damage === 'missing-digest') delete target.contentSha256;
			if (damage === 'conflicting-channels') target.channelCount = 1;
			if (damage === 'duplicate-source') raw.sources.push({ ...target, name: 'Conflicting dialogue owner' });
			if (damage === 'invalid-clip-extent') raw.clips[0]!.sourceStartFrame = 1;
			if (contradictedDigest) target.contentSha256 = contradictedDigest;
		});
		if (damagedPacket) {
			const entries = unzipSync(new Uint8Array(await input.arrayBuffer()));
			entries[asset.entry] = damagedPacket;
			if (contradictedDigest) {
				const raw = JSON.parse(new TextDecoder().decode(entries['manifest.json'])) as { assets: { sourceId: string; sha256: string }[] };
				raw.assets.find(({ sourceId }) => sourceId === dialogue.id)!.sha256 = contradictedDigest;
				entries['manifest.json'] = new TextEncoder().encode(JSON.stringify(raw));
			}
			input = new Blob([Uint8Array.from(zipSync(entries, { level: 0 }))]);
		}
		const result = await archive.importScapeProject(input, store, { recover: true,
			resolveExternalMedia: () => assert.fail('Descriptor-only audio cannot supply the missing saved frame count.') });
		const reopened: unknown = await store.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		const repaired = damage === 'missing-full-packets' || damage === 'missing-partial-packet';
		const keepsDialogue = damage === 'unrelated-metadata' || repaired;
		assert.deepEqual(reopened.sources, keepsDialogue ? project.sources : [other]);
		assert.deepEqual(reopened.clips, keepsDialogue ? project.clips : [tone]);
		assertPcmChannelsEqual(await readCustodyPcm(store, other), [otherPcm], 'independent tone');
		const repairs = (result.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(({ path }) => path.endsWith('.frameCount')) ?? [];
		assert.deepEqual(repairs.map(({ path, reasonCode }) => [path, reasonCode]), repaired ? [['sources[0].frameCount', 'data-reset']] : []);
		if (!keepsDialogue) { assert.equal(await store.getSourceMetadata(dialogue.storageKey), null); return; }
		assertPcmChannelsEqual(await readCustodyPcm(store, original), pcm, 'all verified dialogue packets');
		await controller.actions.project.open(reopened);
		const rendered = await fixture.render(80);
		await controller.actions.project.open(project);
		assertPcmChannelsEqual(rendered, await fixture.render(80), 'reopened programme');
	});
}
