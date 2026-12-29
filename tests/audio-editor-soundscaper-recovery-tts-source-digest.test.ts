/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { unzipSync, zipSync } from 'fflate';
import { ASSISTANCE_TTS_SCRIPT_STORAGE_KEY_PREFIX_V1 } from '../src/common/editor/assistance/assistance-asset-reference-v1.ts';
import { createAssistanceTtsScriptBodyPublicationV1, createAssistanceTtsScriptBodyV1 } from '../src/common/editor/assistance/tts-script-body-publication-v1.ts';
import { ASSISTANCE_TTS_SCRIPT_SCAPE_ENCODING_V1, ASSISTANCE_TTS_SCRIPT_SCAPE_KIND_V1 } from '../src/common/editor/assistance/tts-script-scape-asset-extension-v1.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { canonicalMediaContentBlob } from '../src/common/media/content-digest.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { rewriteScapeManifest, rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

for (const damage of ['unrelated-metadata', 'missing-referenced-source-digest', 'unrelated-corrupt-pcm-and-missing-source-digest',
	'explicit-wrong-source-digest', 'conflicting-script-digest',
	'bad-pcm-body', 'bad-script-body', 'wrong-script-descriptor', 'wrong-script-owner', 'duplicate-source', 'duplicate-script-id'] as const) {
	void test(`A real recovered archive reopens exact script and PCM evidence after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const recipient = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); await recipient.close(); });
		const sampleRate = 48_000;
		const entries = await Promise.all(['dialogue', 'narration', 'legacy-tone'].map(async (id, index) => {
			const pcm = Float32Array.of(0.125 * (index + 1), -0.75, 0.375, -0);
			const packet = new DataView(new ArrayBuffer(4 + pcm.byteLength));
			packet.setUint32(0, pcm.length, true);
			for (const [frame, sample] of pcm.entries()) packet.setFloat32(4 + frame * 4, sample, true);
			const sourceSha256 = digestBytes(new Uint8Array(packet.buffer));
			const source = createAudioSource({ id, sampleRate, name: id, channelCount: 1, frameCount: pcm.length,
				...(index === 2 ? {} : { contentSha256: sourceSha256 }) });
			const clip = createAudioClip({ id: `${id}-clip`, sourceId: source.id, durationFrames: pcm.length, timelineStartFrame: index * 64 });
			const track = createAudioTrack({ id: `${id}-track`, clipIds: [clip.id] });
			const writer = await sender.beginSourceWrite(source.storageKey, source);
			await writer.write([pcm]);
			await writer.commit();
			const script = index === 2 ? null : createAssistanceTtsScriptBodyPublicationV1({
				assetId: `${id}-script`, text: index === 0 ? 'Scene 52 is ready.' : 'Now for the next programme.',
				language: 'en-US', voiceId: 'en_US-lessac-medium', speed: index === 0 ? 1.15 : 0.925,
				source: { sourceId: id, sourceSha256, sourceStartFrame: 0, sourceEndFrame: pcm.length },
				model: { modelId: 'piper-en-us-lessac-medium', modelVersion: '1.0.0', artifactSha256s: ['c3'.repeat(32)] },
				recipe: { id: 'text-to-speech', version: 1 },
			});
			if (script) {
				const { body } = script.reference;
				await sender.writeMediaAsset(body.storageKey, new Blob([script.bytes], { type: body.mimeType }), {
					name: `${body.sha256}.json`, mimeType: body.mimeType, kind: ASSISTANCE_TTS_SCRIPT_SCAPE_KIND_V1,
					encoding: ASSISTANCE_TTS_SCRIPT_SCAPE_ENCODING_V1,
				});
			}
			return { pcm, source, clip, track, script };
		}));
		const scripts = entries.flatMap(({ script }) => script ? [script] : []);
		const target = entries[0]!, targetScript = scripts[0]!, preserved = scripts[1]!;
		const binSources = damage === 'missing-referenced-source-digest' ? createFixtureArray(64, (index) =>
			createAudioSource({ id: `independent-bin-${index}`, sampleRate, name: `Bin Take ${index}`, channelCount: 1, frameCount: 4 })) : [];
		const binPcm = Float32Array.of(-0, 0.125, -0.5, 0.25);
		for (const source of binSources) {
			const writer = await sender.beginSourceWrite(source.storageKey, source);
			await writer.write([binPcm]);
			await writer.commit();
		}
		const binClips = binSources.map(source => createAudioClip({ id: `${source.id}-clip`, sourceId: source.id,
			title: source.name, durationFrames: source.frameCount }));
		const project = createSoundscaperProject({ id: 'recover-tts-pcm-identity', sampleRate,
			sources: [...entries.map(({ source }) => source), ...binSources], clips: entries.map(({ clip }) => clip),
			tracks: entries.map(({ track }) => track), projectBin: { clips: binClips },
			assistanceAssets: scripts.map(({ reference }) => reference),
		});
		const runtime = createSoundscaperScapeNativeRuntime();
		const exported = await runtime.exportScapeProject(project, sender);
		assert.ok(exported.blob);
		const sourceDescriptor = exported.manifest.assets.find(({ sourceId }) => sourceId === target.source.id);
		const otherDescriptor = exported.manifest.assets.find(({ sourceId }) => sourceId === entries[2]!.source.id);
		const scriptDescriptor = exported.manifest.assets.find(({ sourceId }) => sourceId === targetScript.reference.body.storageKey);
		assert.ok(sourceDescriptor && scriptDescriptor && otherDescriptor);
		assert.equal(sourceDescriptor.sha256, targetScript.reference.sourceSha256);
		const foreignScript = damage === 'wrong-script-owner' ? scriptForAnotherSource(targetScript) : null;
		const edited = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { sources: Record<string, unknown>[]; assistanceAssets: Record<string, unknown>[]; metadata: Record<string, unknown> };
			const source = raw.sources[0]!;
			if (damage === 'unrelated-metadata') raw.metadata.year = 2026;
			else if (damage === 'explicit-wrong-source-digest') source.contentSha256 = 'f'.repeat(64);
			else {
				delete source.contentSha256;
				if (damage === 'conflicting-script-digest') raw.assistanceAssets[0]!.sourceSha256 = 'f'.repeat(64);
				if (foreignScript) raw.assistanceAssets[0]!.body = foreignScript.reference;
				if (damage === 'duplicate-source') raw.sources.push({ ...source, name: 'Conflicting source owner' });
				if (damage === 'duplicate-script-id') raw.assistanceAssets.push({ ...raw.assistanceAssets[0] });
			}
		});
		let archive = damage === 'wrong-script-descriptor' || foreignScript ? await rewriteScapeManifest(edited, (manifest: unknown) => {
			const { assets } = manifest as { assets: Record<string, unknown>[] };
			const descriptor = assets.find(({ sourceId }) => sourceId === scriptDescriptor.sourceId);
			assert.ok(descriptor);
			if (foreignScript) Object.assign(descriptor, { sourceId: foreignScript.reference.storageKey,
				entry: foreignScript.entry, size: foreignScript.reference.byteLength, sha256: foreignScript.reference.sha256 });
			else descriptor.mimeType = 'application/json';
		}) : edited;
		const otherAudioOmitted = damage === 'unrelated-corrupt-pcm-and-missing-source-digest';
		if (damage === 'bad-pcm-body' || damage === 'bad-script-body' || foreignScript || otherAudioOmitted) {
			const files = unzipSync(new Uint8Array(await archive.arrayBuffer()));
			if (foreignScript) {
				delete files[scriptDescriptor.entry];
				files[foreignScript.entry] = foreignScript.bytes;
			} else {
				const descriptor = otherAudioOmitted ? otherDescriptor : damage === 'bad-pcm-body' ? sourceDescriptor : scriptDescriptor;
				const corrupted = files[descriptor.entry];
				assert.ok(corrupted);
				const offset = descriptor === scriptDescriptor ? 0 : 4;
				corrupted[offset] = corrupted[offset]! ^ 1;
			}
			archive = new Blob([Uint8Array.from(zipSync(files, { level: 0 }))]);
		}
		let unrelatedIndexed = 0;
		const set = Map.prototype.set;
		const countSources = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, id: unknown, value: unknown) {
			if (typeof id === 'string' && id.startsWith('independent-bin-')) {
				const stack = new Error().stack;
				if (stack?.includes('at exactRecordIdIndex') && stack.includes('at createTtsSourceDigestRecovery')) unrelatedIndexed += 1;
			}
			return set.call(this, id, value);
		});
		let imported: Awaited<ReturnType<typeof runtime.importScapeProject>>;
		try { imported = await runtime.importScapeProject(archive, recipient, { recover: true }); }
		finally { countSources.mock.restore(); }
		const reopened: unknown = await recipient.loadProject(imported.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		const digestRepairs = (imported.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(({ path }) => path.endsWith('.contentSha256')) ?? [];
		const targetAudioOmitted = damage === 'bad-pcm-body' || damage === 'explicit-wrong-source-digest' || damage === 'duplicate-source';
		const retained = otherAudioOmitted ? entries.slice(0, 2) : targetAudioOmitted ? entries.slice(1) : entries;
		assert.deepEqual(reopened.clips, retained.map(({ clip }) => clip));
		for (const { source, pcm } of retained) {
			const stored: number[] = [];
			for await (const chunk of recipient.readSourceChunks(source.storageKey)) stored.push(...chunk.channels[0]!);
			assert.deepEqual(stored, [...pcm]);
		}
		assert.deepEqual(reopened.sources.find(({ id }) => id === 'legacy-tone'), otherAudioOmitted ? undefined : entries[2]!.source);
		const preservedBody = canonicalMediaContentBlob(await recipient.loadMediaAsset(preserved.reference.body.storageKey));
		assert.deepEqual(new Uint8Array(await preservedBody.arrayBuffer()), preserved.bytes);
		if (damage !== 'unrelated-metadata' && damage !== 'missing-referenced-source-digest' && !otherAudioOmitted) {
			assert.deepEqual(reopened.assistanceAssets, [preserved.reference]);
			assert.equal(await recipient.getMediaAssetMetadata(foreignScript?.reference.storageKey ?? targetScript.reference.body.storageKey), null);
			assert.deepEqual(digestRepairs, []);
			const survivingTarget = reopened.sources.find(({ id }) => id === target.source.id);
			if (targetAudioOmitted) assert.equal(survivingTarget, undefined);
			else {
				assert.ok(survivingTarget);
				assert.equal(Object.hasOwn(survivingTarget, 'contentSha256'), false);
			}
			return;
		}
		const targetMetadata = await recipient.getMediaAssetMetadata(targetScript.reference.body.storageKey);
		assert.ok(targetMetadata, 'The independently authenticated script JSON must survive the reopened copy');
		const targetBody = canonicalMediaContentBlob(await recipient.loadMediaAsset(targetScript.reference.body.storageKey));
		assert.deepEqual(new Uint8Array(await targetBody.arrayBuffer()), targetScript.bytes);
		assert.deepEqual(reopened.assistanceAssets, project.assistanceAssets);
		assert.deepEqual(reopened.sources, [...retained.map(({ source }) => source), ...binSources]);
		assert.deepEqual(reopened.projectBin, project.projectBin);
		for (const source of binSources) {
			const stored: number[] = [];
			for await (const chunk of recipient.readSourceChunks(source.storageKey)) stored.push(...chunk.channels[0]!);
			assert.deepEqual(stored, [...binPcm]);
		}
		const reexported = await runtime.exportScapeProject(reopened, recipient);
		assert.deepEqual(reexported.manifest.assets, exported.manifest.assets.filter(asset => !otherAudioOmitted || asset.sourceId !== otherDescriptor.sourceId));
		assert.deepEqual(digestRepairs.map(({ path, reasonCode }) => [path, reasonCode]), damage !== 'unrelated-metadata'
			? [['sources[0].contentSha256', 'data-reset']] : []);
		if (binSources.length) {
			context.diagnostic(`${unrelatedIndexed} unrelated Bin sources indexed while authenticating the missing speech digest`);
			assert.equal(unrelatedIndexed, 0);
		}
	});
}

function scriptForAnotherSource(script: ReturnType<typeof createAssistanceTtsScriptBodyPublicationV1>) {
	const body = createAssistanceTtsScriptBodyV1({ ...script.body, sourceId: 'unrelated-voice' });
	const bytes = new TextEncoder().encode(JSON.stringify(body));
	const sha256 = digestBytes(bytes);
	return { bytes, entry: `assistance-tts-script/${sha256}.json`,
		reference: { ...script.reference.body, sha256, byteLength: bytes.byteLength, storageKey: `${ASSISTANCE_TTS_SCRIPT_STORAGE_KEY_PREFIX_V1}${sha256}` } };
}
