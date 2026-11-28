/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { waveData, wavFixture } from './wave_fixture.ts';

const automationCases = [
	{ mode: 'insertTracks', curve: -0.8 },
	{ mode: 'insertTracks', curve: 0 },
	{ mode: 'insertTracks', curve: 1 },
	{ mode: 'insertAll', curve: 0.8 },
	{ mode: 'insertAll', curve: null },
	{ mode: 'overlap', curve: -0.8 },
] as const;

for (const { mode, curve } of automationCases) void test(`Tracktion ${mode} Paste preserves gain automation ${curve ?? 'with no points'}`, async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-paste-automation-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const input = join(exchangeDirectory, 'input');
	const output = join(exchangeDirectory, 'output');
	const launch = { executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'),
		clipboardDirectory: join(root, 'clipboard') };
	const asset = 'a'.repeat(32);
	const exportId = 'b'.repeat(32);
	const wav = join(output, exportId + '.wav');
	const frames = 32_768;
	const start = 8_192;
	const width = 8_192;
	const sampleRate = 48_000;
	const insertsTime = mode !== 'overlap';
	const render = async (peer: ReturnType<typeof launchTracktionPeer>, revision: number) => {
		await rm(wav, { force: true });
		await peer.request({ kind: 'render', revision, asset: exportId });
		return waveData(await readFile(wav));
	};
	try {
		await Promise.all([mkdir(input, { recursive: true }), mkdir(output, { recursive: true })]);
		await writeFile(join(input, asset + '.wav'), wavFixture(frames));
		const peer = launchTracktionPeer({ ...launch, mode: 'create', sampleRate });
		let pasted: Buffer;
		try {
			const { tracks: [track] } = await peer.request({ kind: 'project', offset: 0 });
			assert.ok(track);
			const trackId = track.id;
			const imported = await peer.request({ kind: 'importFile', trackId, asset, name: 'Tone', start: 0, revision: 0 });
			const lane = { trackId, parameter: 'gainDb' } as const;
			const point = { kind: 'setAutomationPoint', index: null, ...lane } as const;
			let revision: number = imported.revision;
			if (curve !== null) {
				const first = await peer.request({ ...point, revision, frame: 0, value: 0, curve });
				const second = await peer.request({ ...point, revision: first.revision, frame: 24_576, value: -18, curve: 0 });
				revision = second.revision;
			}
			const before = await render(peer, revision);
			await peer.request({ kind: 'copyRange', mode: 'leaveGap', trackId, revision, start: 0, end: width });
			const applied = await peer.request({ kind: 'pasteRange', mode, trackId, revision, start });
			pasted = await render(peer, applied.revision);
			assert.equal(pasted.length, (frames + (insertsTime ? width : 0)) * 4);
			assert.equal(pasted.subarray(0, start * 4).equals(before.subarray(0, start * 4)), true,
				'gain on audio before the insertion must stay the same');
			const laneAfter = await peer.request({ kind: 'trackAutomation', ...lane, revision: applied.revision, offset: 0 });
			if (curve === null) assert.deepEqual(laneAfter.points, []);
			else if (!insertsTime || curve === 1)
				assert.deepEqual(laneAfter.points.map((entry) => entry.frame), [0, 24_576 + (insertsTime ? width : 0)]);
			// The 15 ms gain smoother can be re-targeted every 128 frames at the join.
			// Compare after it settles, or immediately for overlap and constant gain.
			const compareFrom = start + (insertsTime && (curve === null || curve === 1) ? 0 : width);
			for (let frame = compareFrom; frame < frames; ++frame) {
				const shifted = frame + (insertsTime ? width : 0);
				for (const channel of [0, 2]) {
					const original = before.readInt16LE(frame * 4 + channel);
					const moved = pasted.readInt16LE(shifted * 4 + channel);
					assert.ok(Math.abs(original - moved) <= 1, `gain changed at retained frame ${frame}`);
				}
			}
			const undone = await peer.request({ kind: 'undo', revision: applied.revision });
			assert.equal((await render(peer, undone.revision)).equals(before), true);
			const redone = await peer.request({ kind: 'redo', revision: undone.revision });
			assert.equal((await render(peer, redone.revision)).equals(pasted), true);
			await peer.request({ kind: 'save', revision: redone.revision });
		} finally { await peer.close(); }
		const reopened = launchTracktionPeer({ ...launch, mode: 'open' });
		try { assert.equal((await render(reopened, 0)).equals(pasted), true); }
		finally { await reopened.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

for (const mode of ['insertTracks', 'insertAll'] as const) void test(`Tracktion ${mode} Paste keeps aligned durations when moving later clips`, async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-paste-durations-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const input = join(exchangeDirectory, 'input');
	const edit = join(projectDirectory, 'project.tracktionedit');
	const launch = { executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'),
		clipboardDirectory: join(root, 'clipboard') };
	const asset = 'a'.repeat(32);
	const sampleRate = 48_000;
	const aligned = 64 / sampleRate;
	const readDuration = (xml: string, name: string) => {
		const clip = [...xml.matchAll(/<AUDIOCLIP\b[^>]*>/gu)].find(([tag]) => tag.includes(`name="${name}"`));
		return Number(/\blength="([^"]+)"/u.exec(clip?.[0] ?? '')?.[1]);
	};
	try {
		await mkdir(input, { recursive: true });
		await writeFile(join(input, asset + '.wav'), wavFixture(96));
		const created = launchTracktionPeer({ ...launch, mode: 'create', sampleRate });
		let trackId: string;
		try {
			const [track] = (await created.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			trackId = track.id;
			for (const [revision, name, start] of [[0, 'Source', 0], [1, 'Aligned', 768], [2, 'Fractional', 1_000]] as const) {
				await created.request({ kind: 'importFile', revision, trackId, asset, name, start });
			}
			await created.request({ kind: 'save', revision: 3 });
		} finally { await created.close(); }
		const original = await readFile(edit, 'utf8');
		const authored = original.replace(/<AUDIOCLIP\b[^>]*>/gu, (tag) => {
			if (tag.includes('name="Aligned"')) return tag.replace(/\blength="[^"]+"/u, `length="${aligned}"`);
			if (tag.includes('name="Fractional"')) return tag.replace(/\blength="[^"]+"/u, `length="${65.625 / sampleRate}"`);
			return tag;
		});
		assert.notEqual(authored, original);
		await writeFile(edit, authored);
		const peer = launchTracktionPeer({ ...launch, mode: 'open' });
		try {
			const page = { kind: 'clips', trackId, offset: 0 } as const;
			const before = (await peer.request({ ...page, revision: 0 })).clips;
			await peer.request({ kind: 'copyRange', mode: 'leaveGap', trackId, revision: 0, start: 0, end: 128 });
			const pasted = await peer.request({ kind: 'pasteRange', mode, trackId, revision: 0, start: 128 });
			const moved = (await peer.request({ ...page, revision: pasted.revision })).clips;
			assert.deepEqual(moved.map(({ name, start, end }) => [name, start, end]),
				[['Source', 0, 96], ['Source', 128, 224], ['Aligned', 896, 960], ['Fractional', 1128, 1194]]);
			const undone = await peer.request({ kind: 'undo', revision: pasted.revision });
			assert.deepEqual((await peer.request({ ...page, revision: undone.revision })).clips, before);
			const redone = await peer.request({ kind: 'redo', revision: undone.revision });
			assert.deepEqual((await peer.request({ ...page, revision: redone.revision })).clips, moved);
			await peer.request({ kind: 'save', revision: redone.revision });
			const saved = await readFile(edit, 'utf8');
			assert.equal(readDuration(saved, 'Aligned'), aligned, 'only the start should change on an aligned clip');
			assert.ok(Math.abs(readDuration(saved, 'Fractional') * sampleRate - 66) < 1e-8);
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});
