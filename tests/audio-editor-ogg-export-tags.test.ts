/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { BlobSource, EncodedPacketSink, Input, OGG } from 'mediabunny';
import { writeOggFileMetadata } from '../src/common/editor/ogg-comment-metadata.ts';
import { repeatedVorbisCommentsFixture } from './helpers/repeated-vorbis-comments-fixture.ts';

for (const format of ['opus', 'ogg-vorbis'] as const) {
	test(`${format} export can span several comment pages without changing audio packets`, async () => {
		const source = await repeatedVorbisCommentsFixture(format);
		const lyrics = 'été\n'.repeat(30_000);
		const tagged = await writeOggFileMetadata(source, format, { title: 'Studio take', lyrics });
		const original = await readOgg(source);
		const updated = await readOgg(tagged);
		assert.equal(updated.tags.title, 'Studio take');
		assert.equal(updated.tags.lyrics, lyrics);
		assert.ok(original.packets.length > 0);
		assert.deepEqual(updated.packets, original.packets);
	});
}

async function readOgg(blob: Blob) {
	const input = new Input({ source: new BlobSource(blob), formats: [OGG] });
	try {
		const track = await input.getPrimaryAudioTrack();
		assert.ok(track);
		const packets: Array<{ data: Uint8Array; timestamp: number; duration: number }> = [];
		for await (const { data, timestamp, duration } of new EncodedPacketSink(track).packets()) {
			packets.push({ data, timestamp, duration });
		}
		return { packets, tags: await input.getMetadataTags() };
	} finally {
		input.dispose();
	}
}
