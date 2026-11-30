/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { TracktionProjectService } from '../../../desktop/tracktion-project-service.ts';
import { legacySoundscaperArchive } from './legacy_project_fixture.ts';
import { waveData } from './wave_fixture.ts';

test('desktop opens an editable legacy Soundscaper archive as a separate Tracktion project', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable, 'Build the Tracktion peer first.');
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-legacy-'));
	const destination = join(root, 'projects');
	const archive = join(root, 'Previous Mix.sscape');
	const output = join(root, 'mix.wav');
	let selected = archive;
	const owner = {};
	const service = new TracktionProjectService({
		scratchRoot: join(root, 'scratch'), isOwnerCurrent: (caller) => caller === owner,
		chooseCreateDirectory: async () => destination, chooseOpenProject: async () => selected,
		chooseWave: async () => null, chooseExport: async () => output,
		startPeer: async (options) => launchTracktionPeer({ ...options, executable }),
	});
	try {
		await mkdir(destination);
		const original = await legacySoundscaperArchive();
		const originalBytes = Buffer.from(await original.arrayBuffer());
		await writeFile(archive, originalBytes);

		const opened = await service.request(owner, { kind: 'open' });
		assert.ok(opened && 'sessionId' in opened);
		assert.equal(opened.project.sampleRate, 48_000);
		assert.deepEqual(opened.project.tracks.map(({ name, clipCount }) => [name, clipCount]), [['Drums & keys', 1], ['Second track', 1]]);
		const track = opened.project.tracks[0];
		assert.ok(track);
		const clips = { kind: 'clips', trackId: track.id, offset: 0 } as const;
		const before = await service.request(owner, { ...clips, sessionId: opened.sessionId, revision: 0 });
		assert.ok(before && 'clips' in before);
		const clip = before.clips[0];
		assert.ok(clip);
		assert.deepEqual([clip.name, clip.start, clip.end, clip.sourceOffset], ['<Lead>', 64, 128, 24]);
		await service.request(owner, { kind: 'render', sessionId: opened.sessionId, revision: 0 });
		const pcm = waveData(await readFile(output));
		assert.equal(pcm.length, 128 * 4);
		assert.deepEqual(pcm.subarray(0, 64 * 4), Buffer.alloc(64 * 4));
		assert.ok(Math.abs(pcm.readInt16LE(64 * 4) - 1536) <= 1);
		assert.ok(Math.abs(pcm.readInt16LE(64 * 4 + 2) + 8192) <= 1);
		const moved = await service.request(owner, { kind: 'moveClip', sessionId: opened.sessionId, revision: 0,
			trackId: track.id, clipId: clip.id, start: 80 });
		assert.ok(moved && 'revision' in moved);
		await service.request(owner, { kind: 'save', sessionId: opened.sessionId, revision: moved.revision });
		await service.request(owner, { kind: 'close', sessionId: opened.sessionId });
		const children = await readdir(destination);
		assert.equal(children.length, 1);
		assert.equal((await readdir(join(destination, opened.name, 'media'))).length, 1, 'Shared source is staged once.');
		selected = join(destination, opened.name, 'project.tracktionedit');
		const reopened = await service.request(owner, { kind: 'open' });
		assert.ok(reopened && 'sessionId' in reopened);
		const after = await service.request(owner, { ...clips, sessionId: reopened.sessionId, revision: 0 });
		assert.ok(after && 'clips' in after);
		assert.deepEqual(after.clips, [{ ...clip, start: 80, end: 144 }]);
		assert.deepEqual(await readFile(archive), originalBytes);

		selected = join(root, 'Truncated.sscape');
		await writeFile(selected, originalBytes.subarray(0, 8));
		await assert.rejects(service.request(owner, { kind: 'open' }), /archive|ZIP/u);
		assert.deepEqual(await readdir(destination), children, 'A refused archive leaves no partial project.');
		assert.deepEqual(await service.request(owner, { kind: 'project', sessionId: reopened.sessionId, offset: 0 }), reopened.project);

		const withPlugin = await legacySoundscaperArchive({ effect: true });
		selected = join(root, 'Phaser mix.sscape');
		await writeFile(selected, Buffer.from(await withPlugin.arrayBuffer()));
		const effected = await service.request(owner, { kind: 'open' });
		assert.ok(effected && 'sessionId' in effected);
		await service.request(owner, { kind: 'render', sessionId: effected.sessionId, revision: 0 });
		const phaserPcm = waveData(await readFile(output));
		assert.equal(phaserPcm.length, pcm.length);
		assert.notDeepEqual(phaserPcm, pcm, 'The converted Edit renders its saved Phaser.');

		selected = join(root, 'Bus mix.sscape');
		await writeFile(selected, Buffer.from(await (await legacySoundscaperArchive({ bus: true })).arrayBuffer()));
		const routed = await service.request(owner, { kind: 'open' });
		assert.ok(routed && 'sessionId' in routed);
		assert.deepEqual(routed.project.tracks.map(({ name, clipCount }) => [name, clipCount]),
			[['Drums & keys', 1], ['Second track', 1], ['Music bus', 0]]);
		await service.request(owner, { kind: 'render', sessionId: routed.sessionId, revision: 0 });
		const routedPcm = waveData(await readFile(output));
		assert.equal(routedPcm.length, 128 * 4);
		assert.ok(Math.abs(routedPcm.readInt16LE(64 * 4) - 768) <= 1);
		assert.ok(Math.abs(routedPcm.readInt16LE(64 * 4 + 2) + 4096) <= 1);
		const bus = routed.project.tracks[2];
		assert.ok(bus);
		const change = await service.request(owner, { kind: 'setTrackMix', sessionId: routed.sessionId, revision: 0,
			trackId: bus.id, gainDb: 0, pan: 0, muted: false, solo: false });
		assert.ok(change && 'revision' in change);
		await service.request(owner, { kind: 'save', sessionId: routed.sessionId, revision: change.revision });
		await service.request(owner, { kind: 'close', sessionId: routed.sessionId });
		selected = join(destination, routed.name, 'project.tracktionedit');
		const coldRouting = await service.request(owner, { kind: 'open' });
		assert.ok(coldRouting && 'sessionId' in coldRouting);
		await service.request(owner, { kind: 'render', sessionId: coldRouting.sessionId, revision: 0 });
		assert.deepEqual(waveData(await readFile(output)), pcm, 'Tracktion reopens the bus and applies its independently edited fader.');
		for (const [aux, multiplier] of [['pre-fader', 1.5], ['post-fader', 1.25]] as const) {
			selected = join(root, `Parallel ${aux}.sscape`);
			await writeFile(selected, Buffer.from(await (await legacySoundscaperArchive({ aux })).arrayBuffer()));
			const parallel = await service.request(owner, { kind: 'open' });
			assert.ok(parallel && 'sessionId' in parallel);
			assert.equal(parallel.project.tracks[2]?.name, 'Parallel return');
			await service.request(owner, { kind: 'render', sessionId: parallel.sessionId, revision: 0 });
			const wet = waveData(await readFile(output));
			assert.equal(wet.length, 128 * 4);
			assert.ok(Math.abs(wet.readInt16LE(64 * 4) - 1536 * multiplier) <= 1);
			assert.ok(Math.abs(wet.readInt16LE(64 * 4 + 2) + 8192 * multiplier) <= 1);
		}

		selected = join(root, 'Automated mix.sscape');
		await writeFile(selected, Buffer.from(await (await legacySoundscaperArchive({ automation: 'hold' })).arrayBuffer()));
		const automated = await service.request(owner, { kind: 'open' });
		assert.ok(automated && 'sessionId' in automated);
		const [voice, muted] = automated.project.tracks;
		assert.ok(voice && muted);
		const lane = await service.request(owner, { kind: 'trackAutomation', sessionId: automated.sessionId, trackId: voice.id,
			revision: 0, parameter: 'gainDb', offset: 0 });
		assert.ok(lane && 'points' in lane);
		assert.deepEqual(lane.points.map(({ frame, value, curve }) => [frame, Math.round(value * 100), curve]),
			[[0, -602, 1], [24_000, -1204, 0]]);
		const pan = await service.request(owner, { kind: 'trackAutomation', sessionId: automated.sessionId, trackId: muted.id,
			revision: 0, parameter: 'pan', offset: 0 });
		assert.ok(pan && 'points' in pan);
		assert.deepEqual(pan.points.map(({ frame, value, curve }) => [frame, value, curve]), [[0, -0.5, 0], [24_000, 0.5, 0]]);
		await service.request(owner, { kind: 'render', sessionId: automated.sessionId, revision: 0 });
		const automatedMix = waveData(await readFile(output));
		assert.equal(automatedMix.length, 48_000 * 4);
		assert.ok(Math.abs(automatedMix.readInt16LE(12_000 * 4) - 4096) <= 1);
		assert.ok(Math.abs(automatedMix.readInt16LE(36_000 * 4) - 2048) <= 1);

		selected = join(root, 'Linear gain.sscape');
		await writeFile(selected, Buffer.from(await (await legacySoundscaperArchive({ automation: 'linear' })).arrayBuffer()));
		const linear = await service.request(owner, { kind: 'open' });
		assert.ok(linear && 'sessionId' in linear);
		await service.request(owner, { kind: 'render', sessionId: linear.sessionId, revision: 0 });
		const linearMix = waveData(await readFile(output));
		assert.equal(linearMix.length, automatedMix.length);
		assert.ok(Math.abs(linearMix.readInt16LE(12_000 * 4) - 3072) <= 1);
		assert.ok(Math.abs(linearMix.readInt16LE(36_000 * 4) - 2048) <= 1);
		await service.request(owner, { kind: 'save', sessionId: linear.sessionId, revision: 0 });
		await service.request(owner, { kind: 'close', sessionId: linear.sessionId });
		selected = join(destination, linear.name, 'project.tracktionedit');
		const coldLinear = await service.request(owner, { kind: 'open' });
		assert.ok(coldLinear && 'sessionId' in coldLinear);
		await service.request(owner, { kind: 'render', sessionId: coldLinear.sessionId, revision: 0 });
		assert.deepEqual(waveData(await readFile(output)), linearMix);
	} finally {
		try { await service.dispose(); }
		finally { await rm(root, { recursive: true, force: true }); }
	}
});
