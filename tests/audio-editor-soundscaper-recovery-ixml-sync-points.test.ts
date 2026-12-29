/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createExportPlan } from '../src/common/editor/export.js';
import { parseIxmlPayload } from '../src/common/editor/ixml.ts';
import { projectForRuntimeConsumers } from '../src/common/editor/project-current-runtime.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { audioBufferChannels } from '../src/common/editor/rendered-audio-channels.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createSoundscaperProject, validateSoundscaperProject, type SoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { createNodeWebAudioEngineFactory } from './helpers/node-web-audio-engine.ts';
import { readRiffChunks } from './helpers/read-riff-chunks.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const text = new TextEncoder();
const rawXml = '<BWFXML><IXML_VERSION>1.5</IXML_VERSION><PROJECT>Drama</PROJECT><SCENE>52</SCENE>'
	+ '<TAKE>004</TAKE><NOTE>Production slates</NOTE>'
	+ '<SPEED><TIMECODE_RATE>25/1</TIMECODE_RATE><TIMECODE_FLAG>NDF</TIMECODE_FLAG><FILE_SAMPLE_RATE>48000</FILE_SAMPLE_RATE></SPEED>'
	+ '<TRACK_LIST><TRACK_COUNT>2</TRACK_COUNT><TRACK><CHANNEL_INDEX>1</CHANNEL_INDEX><NAME>Boom</NAME><FUNCTION>Dialogue</FUNCTION></TRACK>'
	+ '<TRACK><CHANNEL_INDEX>2</CHANNEL_INDEX><NAME>Radio</NAME><FUNCTION>Dialogue</FUNCTION></TRACK></TRACK_LIST>'
	+ '<SYNC_POINT_LIST><SYNC_POINT_COUNT>2</SYNC_POINT_COUNT>'
	+ '<SYNC_POINT><SYNC_POINT_TYPE>RELATIVE</SYNC_POINT_TYPE><SYNC_POINT_FUNCTION>SLATE</SYNC_POINT_FUNCTION><SYNC_POINT_LOW>80</SYNC_POINT_LOW><SYNC_POINT_HIGH>0</SYNC_POINT_HIGH></SYNC_POINT>'
	+ '<SYNC_POINT><SYNC_POINT_TYPE>RELATIVE</SYNC_POINT_TYPE><SYNC_POINT_FUNCTION>MARKER</SYNC_POINT_FUNCTION><SYNC_POINT_LOW>101</SYNC_POINT_LOW><SYNC_POINT_HIGH>0</SYNC_POINT_HIGH></SYNC_POINT>'
	+ '</SYNC_POINT_LIST><RECORDER_NOTE confidence="manual">Control &amp; proof</RECORDER_NOTE></BWFXML>';

for (const damage of ['unrelated-metadata', 'invalid-sample-count', 'multiple-invalid-counts', 'conflicting-sample-count', 'conflicting-track-name',
	'missing-original-xml', 'malformed-original-xml', 'different-point-identity', 'missing-point-row', 'missing-point-with-conflicting-count',
	'missing-point-with-malformed-xml', 'invalid-sync-inventory', 'invalid-sync-inventory-with-conflicting-track',
	'invalid-sync-inventory-with-malformed-xml', 'invalid-track-inventory', 'invalid-track-inventory-with-conflicting-sync',
	'invalid-track-inventory-with-malformed-xml', 'invalid-track-and-sync-inventory', 'missing-track-row',
	'missing-track-row-with-conflicting-sibling', 'missing-track-row-with-size-mismatch', 'missing-track-row-with-malformed-xml',
	'invalid-track-channel', 'invalid-track-channel-with-conflicting-name', 'invalid-track-channel-with-conflicting-sibling',
	'invalid-track-channel-with-malformed-xml'] as const) {
	void test(`A real recovered copy exports exact iXML metadata after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const recipient = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); await recipient.close(); });
		const sampleRate = 48_000;
		const pcm = createFixtureSamples(160, (index) => ((index * 17) % 97 - 48) / 64);
		const packet = new DataView(new ArrayBuffer(4 + pcm.byteLength));
		packet.setUint32(0, pcm.length, true);
		for (const [index, sample] of pcm.entries()) packet.setFloat32(4 + index * 4, sample, true);
		const source = createAudioSource({ id: 'dialogue', frameCount: pcm.length, sampleRate, channelCount: 1,
			contentSha256: digestBytes(new Uint8Array(packet.buffer)) });
		const clip = createAudioClip({ id: 'dialogue-clip', sourceId: source.id, durationFrames: pcm.length });
		const track = createAudioTrack({ id: 'dialogue-track', clipIds: [clip.id] });
		const ixml = parseIxmlPayload(text.encode(rawXml));
		const project = createSoundscaperProject({ id: 'archive-ixml-recovery', sampleRate, masterChannels: 1,
			sources: [source], clips: [clip], tracks: [track], selection: { startFrame: 24, endFrame: 128, trackIds: [track.id] },
			metadata: { title: 'Edited scene', album: 'Production cues', ixml, bext: {
				description: 'Scene 52 production edit', originator: 'On-set recorder', originatorReference: 'SC52-A04',
				originationDate: '2026-03-05', originationTime: '12:34:56', timeReference: '4800000',
			} },
		});
		const writer = await sender.beginSourceWrite(source.storageKey, source);
		await writer.write([pcm]);
		await writer.commit();
		const engine = createNodeWebAudioEngineFactory(context).createEngine();
		const renderDelivery = async (value: SoundscaperProject, store: typeof recipient) => {
			const input = value.sources[0];
			assert.ok(input?.kind === 'audio');
			const stored: number[] = [];
			for await (const chunk of store.readSourceChunks(input.storageKey)) stored.push(...chunk.channels[0]!);
			assert.deepEqual(stored, [...pcm]);
			const buffer = new AudioBuffer({ numberOfChannels: 1, length: pcm.length, sampleRate });
			buffer.copyToChannel(Float32Array.from(stored), 0);
			engine.loadProject(projectForRuntimeConsumers(value), new Map([[input.id, buffer]]));
			const plan = createExportPlan(value, { format: 'bwf', range: 'selection', productName: 'Soundscaper',
				bitDepth: 24, channelCount: 1, sampleRate });
			assert.deepEqual([plan.range.startFrame, plan.range.endFrame, plan.outputFrames], [24, 128, 104]);
			const audio = await engine.renderMix({ startFrame: plan.range.startFrame, endFrame: plan.range.endFrame, includeTail: false });
			const bytes = Uint8Array.from(encodeWav(audioBufferChannels(audio), { sampleRate, bitDepth: 24, dither: false, bext: plan.bext, ixml: plan.ixml }));
			return readRiffChunks(bytes);
		};
		const original = await renderDelivery(project, sender);
		const originalXML = original.get('iXML');
		assert.ok(originalXML);
		assert.deepEqual(parseIxmlPayload(originalXML).syncPoints.map(point => [point.function, point.sampleCount]), [['SLATE', '56'], ['MARKER', '77']]);
		const runtime = createSoundscaperScapeNativeRuntime();
		const exported = await runtime.exportScapeProject(project, sender);
		assert.ok(exported.blob);
		const archive = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { metadata: { year: unknown; ixml: {
				rawXml: string; syncPoints: ({ sampleCount: string; function: string } | null)[];
				tracks: ({ name: string; channelIndex: number } | null)[];
			} } };
			if (damage === 'unrelated-metadata') raw.metadata.year = 2026;
			else {
				const saved = raw.metadata.ixml;
				if (damage.startsWith('invalid-sync-inventory') || damage === 'invalid-track-and-sync-inventory') {
					Object.assign(saved, { syncPoints: 'Unreadable sync inventory' });
				} else if (damage === 'invalid-track-inventory-with-conflicting-sync') saved.syncPoints[0]!.sampleCount = '81';
				else if (damage.startsWith('missing-point')) saved.syncPoints[0] = null;
				else if (!damage.startsWith('invalid-track-') && !damage.startsWith('missing-track-row')) saved.syncPoints[0]!.sampleCount = '-1';
				if (damage.startsWith('invalid-track-inventory') || damage === 'invalid-track-and-sync-inventory') {
					Object.assign(saved, { tracks: 'Unreadable track inventory' });
				}
				if (damage === 'multiple-invalid-counts') saved.syncPoints[1]!.sampleCount = 'unknown';
				if (damage === 'conflicting-sample-count' || damage === 'missing-point-with-conflicting-count') saved.syncPoints[1]!.sampleCount = '700';
				if (damage === 'conflicting-track-name' || damage === 'invalid-sync-inventory-with-conflicting-track') {
					saved.tracks[0]!.name = 'An independently edited label';
				}
				if (damage.startsWith('missing-track-row')) saved.tracks[0] = null;
				if (damage === 'missing-track-row-with-conflicting-sibling') saved.tracks[1]!.name = 'Edited radio name';
				if (damage === 'missing-track-row-with-size-mismatch') saved.tracks.pop();
				if (damage.startsWith('invalid-track-channel')) saved.tracks[0]!.channelIndex = 0;
				if (damage === 'invalid-track-channel-with-conflicting-name') saved.tracks[0]!.name = 'Edited first track';
				if (damage === 'invalid-track-channel-with-conflicting-sibling') saved.tracks[1]!.channelIndex = 3;
				if (damage === 'missing-original-xml') saved.rawXml = '';
				if (damage === 'malformed-original-xml' || damage.endsWith('with-malformed-xml')) saved.rawXml = '<BWFXML><NOTE>Unfinished';
				if (damage === 'different-point-identity') saved.syncPoints[0]!.function = 'OTHER';
			}
		});
		const recovered = await runtime.importScapeProject(archive, recipient, { recover: true });
		const reopened: unknown = await recipient.loadProject(recovered.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(reopened.clips, project.clips);
		assert.deepEqual(reopened.selection, project.selection);
		assert.equal(reopened.metadata.album, project.metadata.album);
		const delivered = await renderDelivery(reopened, recipient);
		assert.deepEqual(delivered.get('data'), original.get('data'));
		assert.deepEqual(delivered.get('bext'), original.get('bext'));
		const ixmlRepairs = (recovered.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(({ path }) => path.startsWith('metadata.ixml.')) ?? [];
		const slots = damage === 'invalid-sample-count' || damage === 'missing-point-row' ? [0] : damage === 'multiple-invalid-counts' ? [0, 1] : [];
		const restoredSyncs = damage === 'invalid-sync-inventory' || damage === 'invalid-track-and-sync-inventory';
		const restoredTracks = damage === 'invalid-track-inventory' || damage === 'invalid-track-and-sync-inventory';
		const restoredTrackRow = damage === 'missing-track-row';
		const restoredTrackChannel = damage === 'invalid-track-channel';
		if (damage !== 'unrelated-metadata' && !slots.length && !restoredSyncs && !restoredTracks && !restoredTrackRow && !restoredTrackChannel) {
			assert.equal(reopened.metadata.ixml, undefined);
			assert.equal(delivered.get('iXML'), undefined);
			assert.deepEqual(ixmlRepairs, []);
			return;
		}
		assert.ok(delivered.has('iXML'), 'the selected broadcast delivery must retain its recorder sync points');
		assert.deepEqual(delivered.get('iXML'), originalXML);
		assert.deepEqual(reopened.metadata.ixml, ixml);
		const expectedRepairs = restoredSyncs ? [['metadata.ixml.syncPoints', 'data-reset']] : slots.map(slot =>
			[`metadata.ixml.syncPoints[${String(slot)}]${damage === 'missing-point-row' ? '' : '.sampleCount'}`, 'data-reset']);
		if (restoredTracks) expectedRepairs.push(['metadata.ixml.tracks', 'data-reset']);
		if (restoredTrackRow) expectedRepairs.push(['metadata.ixml.tracks[0]', 'data-reset']);
		if (restoredTrackChannel) expectedRepairs.push(['metadata.ixml.tracks[0].channelIndex', 'data-reset']);
		assert.deepEqual(ixmlRepairs.map(({ path, reasonCode }) => [path, reasonCode]), expectedRepairs);
	});
}
