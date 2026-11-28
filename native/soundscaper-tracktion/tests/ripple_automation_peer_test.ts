/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import type { TracktionAutomationPointResult, TracktionEditResult } from '../../../src/soundscaper/tracktion-project-contract.ts';
import { waveData, wavFixture } from './wave_fixture.ts';

const cases = [
	{ shape: 'linear', curve: 0, start: 8_192, end: 16_384, firstFrame: 0 },
	{ shape: 'quadratic', curve: 0.3, start: 8_192, end: 16_384, firstFrame: 0 },
	{ shape: 'curved plateau', curve: 0.8, start: 8_192, end: 16_384, firstFrame: 0 },
	{ shape: 'step', curve: 1, start: 8_192, end: 16_384, firstFrame: 0 },
	{ shape: 'terminal step', curve: 1, start: 8_192, end: 24_576, firstFrame: 0 },
	{ shape: 'curve after the cut', curve: 0.8, start: 2_048, end: 4_096, firstFrame: 8_192 },
	{ shape: 'first point at the cut end', curve: 0.8, start: 4_096, end: 8_192, firstFrame: 8_192 },
] as const;

for (const { shape, curve, start, end, firstFrame } of cases) void test(`Tracktion ripple preserves gain outside the join smoother for ${shape}`, async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-automation-splice-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const input = join(exchangeDirectory, 'input');
	const output = join(exchangeDirectory, 'output');
	const asset = 'a'.repeat(32);
	const target = 'b'.repeat(32);
	const file = join(output, `${target}.wav`);
	const launch = { executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state') };
	const rate = 48_000;
	const settlingFrames = 8_192;
	const frames = 32_768;
	const project = { kind: 'project', offset: 0 } as const;
	const render = async (peer: ReturnType<typeof launchTracktionPeer>, revision: number) => {
		await rm(file, { force: true });
		await peer.request({ kind: 'render', revision, asset: target });
		return waveData(await readFile(file));
	};
	try {
		await Promise.all([mkdir(input, { recursive: true }), mkdir(output, { recursive: true })]);
		await writeFile(join(input, `${asset}.wav`), wavFixture(frames));
		const peer = launchTracktionPeer({ ...launch, mode: 'create', sampleRate: rate });
		let after: Buffer;
		try {
			const { tracks: [track] } = await peer.request(project);
			assert.ok(track);
			const imported = await peer.request({ kind: 'importFile', revision: 0, trackId: track.id, asset, start: 0, name: 'Tone' });
			const gain = { trackId: track.id, parameter: 'gainDb' } as const;
			const point = { ...gain, kind: 'setAutomationPoint', index: null } as const;
			const first = await peer.request({ ...point, revision: imported.revision, frame: firstFrame, value: 0, curve });
			const last = await peer.request({ ...point, revision: first.revision, frame: 24_576, value: -18, curve: 0 });
			const before = await render(peer, last.revision);
			const ripple = await peer.request({ kind: 'deleteRange', mode: 'track', trackId: track.id, revision: last.revision, start, end });
			if (firstFrame >= end) {
				const lane = await peer.request({ ...gain, kind: 'trackAutomation', revision: ripple.revision, offset: 0 });
				assert.deepEqual(lane.points.map((entry) => entry.frame), [firstFrame - (end - start), 24_576 - (end - start)]);
			}
			after = await render(peer, ripple.revision);
			assert.equal(after.length, (frames - (end - start)) * 4);
			assert.ok(after.subarray(0, start * 4).equals(before.subarray(0, start * 4)), 'audio before the deletion keeps its gain');
			// Changing automation targets every 128 frames can extend the stock gain
			// smoother's settling time beyond a single 15 ms ramp.
			for (let frame = start + settlingFrames; frame < after.length / 4; ++frame) {
				for (const channel of [0, 2]) {
					const actual = after.readInt16LE(frame * 4 + channel);
					const expected = before.readInt16LE((frame + end - start) * 4 + channel);
					assert.ok(Math.abs(actual - expected) <= 1, `retained frame ${frame} changed after gain settles`);
				}
			}
			if (curve === 0) {
				const desired = before.readInt16LE((end + 64) * 4);
				const initial = after.readInt16LE((start - 1) * 4);
				const actual = after.readInt16LE((start + 64) * 4);
				assert.ok(Math.abs(desired - actual) < 0.95 * Math.abs(desired - initial),
					'the first sub-block must start smoothing toward the retained right-side value');
			}

			const undone = await peer.request({ kind: 'undo', revision: ripple.revision });
			assert.ok((await render(peer, undone.revision)).equals(before));
			const redone = await peer.request({ kind: 'redo', revision: undone.revision });
			assert.ok((await render(peer, redone.revision)).equals(after));
			let revision: number = redone.revision;
			if (shape === 'curved plateau') {
				const lane = await peer.request({ ...gain, kind: 'trackAutomation', revision, offset: 0 });
				const left = lane.points.findIndex((entry) => entry.frame === start);
				const right = left + 1;
				assert.ok(left >= 0 && lane.points[right]?.frame === start && lane.points[right + 1]?.frame !== start,
					'both sides of a gain splice remain editable');
				for (const index of [left, right]) {
					const edited: TracktionAutomationPointResult = await peer.request({ ...point, revision, index, frame: start, value: -6, curve: 0 });
					const updated = await render(peer, edited.revision);
					const prefixUnchanged = updated.subarray(0, start * 4).equals(after.subarray(0, start * 4));
					assert.equal(prefixUnchanged, index === right, 'only the left splice point changes gain before the join');
						const tail: number = (start + settlingFrames) * 4;
					for (let offset = tail; offset < after.length; offset += 2) {
						const difference = Math.abs(updated.readInt16LE(offset) - after.readInt16LE(offset));
						if (index === left) assert.ok(difference <= 1, 'editing the left splice point keeps the right-side curve');
					}
					if (index === right) assert.ok(!updated.subarray(tail).equals(after.subarray(tail)), 'the right splice point changes the right-side curve');
					const restored: TracktionEditResult = await peer.request({ kind: 'undo', revision: edited.revision });
					assert.ok((await render(peer, restored.revision)).equals(after), 'Undo restores the original retained curve shape');
					revision = restored.revision;
				}
			}
			await peer.request({ kind: 'save', revision });
		} finally { await peer.close(); }

		const reopened = launchTracktionPeer({ ...launch, mode: 'open' });
		try { assert.ok((await render(reopened, 0)).equals(after), 'Save and Open retain the spliced gain envelope'); }
		finally { await reopened.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});
