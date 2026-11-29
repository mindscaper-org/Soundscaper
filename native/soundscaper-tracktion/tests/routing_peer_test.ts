/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { buildLegacyTracktionEdit } from '../../../src/soundscaper/tracktion-legacy-edit.ts';
import { readTracktionRoutingTrackId, type TracktionCompressor } from '../../../src/soundscaper/tracktion-routing-contract.ts';
import { assignmentChangeFrame, tracktionParallelAssignmentProject } from './parallel_assignment_fixture.ts';
import { assertSidechainRender, sidechainProjectEntries } from './sidechain_fixture.ts';
import { waveData, wavFixture } from './wave_fixture.ts';

for (const mutedPreFader of [false, true]) test(`Tracktion combines parallel assignments before each destination fader${mutedPreFader ? ' with muted pre-fader taps' : ''}`, async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable, 'Build the Tracktion peer first.');
	const { project, source } = tracktionParallelAssignmentProject({ mutedPreFader });
	const { edit, media } = buildLegacyTracktionEdit(project);
	const item = media.get(source.id);
	assert.ok(item);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-assignments-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		await Promise.all([writeFile(join(projectDirectory, item.path), wavFixture(source.frameCount)),
			writeFile(join(projectDirectory, 'project.tracktionedit'), edit)]);
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			const asset = 'a'.repeat(32);
			const start = assignmentChangeFrame - 1_303, end = assignmentChangeFrame + 1_271;
			await peer.request({ kind: 'renderPcm', revision: 0, start, end, asset });
			const pcm = waveData(await readFile(join(output, `${asset}.wav`)));
			assert.equal(pcm.length, (end - start) * 8);
			for (let frame = start; frame < end; frame += 1) {
				const offset = (frame - start) * 8;
				const expected = .125 * (mutedPreFader ? .1484375 : frame < assignmentChangeFrame ? .234375 : .28125);
				assert.ok(Math.abs(pcm.readFloatLE(offset) - expected) < 1e-7, `left at ${frame}: ${pcm.readFloatLE(offset)}`);
				assert.ok(Math.abs(pcm.readFloatLE(offset + 4) + expected / 2) < 1e-7, `right at ${frame}: ${pcm.readFloatLE(offset + 4)}`);
			}
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('Tracktion authors a group output and a compressor keyed by a detector track', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable, 'Build the Tracktion peer first.');
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-routing-'));
	const projectDirectory = join(root, 'Edit');
	const exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	const open = () => launchTracktionPeer({ executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' });
	const program = '10';
	const detector = '20';
	const compressor: TracktionCompressor = { detectorTrackId: detector, thresholdDb: -20, slope: 0.1, attackMs: 3, releaseMs: 30, enabled: true };
	let group: `${bigint}`;
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		await Promise.all(Object.entries(sidechainProjectEntries(false)).map(([path, data]) => writeFile(join(projectDirectory, path), data)));
		const peer = open();
		async function render(target: ReturnType<typeof open>, revision: number, asset: string): Promise<Buffer> {
			await target.request({ kind: 'render', revision, asset });
			return waveData(await readFile(join(output, `${asset}.wav`)));
		}
		try {
			const muted = await peer.request({ kind: 'setTrackOutput', trackId: detector, revision: 0, output: 'none' });
			const keyed = await peer.request({ kind: 'setTrackCompressor', trackId: program, revision: muted.revision, compressor });
			assert.deepEqual(keyed.history, { canUndo: true, canRedo: false });
			// Tracktion's default wires sum the two detector channels into its mono trigger.
			assertSidechainRender(await render(peer, keyed.revision, 'a1'.repeat(16)), 389);
			await assert.rejects(peer.request({ kind: 'setTrackOutput', trackId: program, revision: keyed.revision, output: detector }), /cycle/u);
			await assert.rejects(peer.request({ kind: 'setTrackCompressor', trackId: detector, revision: keyed.revision,
				compressor: { ...compressor, detectorTrackId: program } }), /cycle/u);
			const added = await peer.request({ kind: 'addTrack', revision: keyed.revision, name: 'Group' });
			assert.ok(added.itemId);
			group = readTracktionRoutingTrackId(added.itemId);
			const fader = await peer.request({ kind: 'setTrackMix', trackId: group, revision: added.revision, gainDb: -6, pan: 0, muted: false, solo: false });
			const routed = await peer.request({ kind: 'setTrackOutput', trackId: program, revision: fader.revision, output: group });
			const undone = await peer.request({ kind: 'undo', revision: routed.revision });
			assertSidechainRender(await render(peer, undone.revision, 'a2'.repeat(16)), 389);
			const redone = await peer.request({ kind: 'redo', revision: undone.revision });
			const attenuated = await render(peer, redone.revision, 'a3'.repeat(16));
			assert.ok(Math.abs(attenuated.readInt16LE(8_000 * 4) - 1026) <= 1);
			assert.ok(Math.abs(attenuated.readInt16LE(24_000 * 4) - 195) <= 1);
			await peer.request({ kind: 'save', revision: redone.revision });
		} finally { await peer.close(); }
		const reopened = open();
		try {
			const routing = await reopened.request({ kind: 'trackRouting', trackId: program, revision: 0 });
			assert.equal(routing.output, group);
			assert.equal(routing.compressor?.detectorTrackId, detector);
			assert.equal((await reopened.request({ kind: 'trackRouting', trackId: detector, revision: 0 })).output, 'none');
			const pcm = await render(reopened, 0, 'a4'.repeat(16));
			assert.ok(Math.abs(pcm.readInt16LE(24_000 * 4) - 195) <= 1);
			const removed = await reopened.request({ kind: 'setTrackCompressor', trackId: program, revision: 0, compressor: null });
			assert.equal((await reopened.request({ kind: 'trackRouting', trackId: program, revision: removed.revision })).compressor, null);
			const dry = await render(reopened, removed.revision, 'a5'.repeat(16));
			assert.ok(Math.abs(dry.readInt16LE(24_000 * 4) - 1026) <= 1);
			const undone = await reopened.request({ kind: 'undo', revision: removed.revision });
			const restored = await render(reopened, undone.revision, 'a6'.repeat(16));
			assert.ok(Math.abs(restored.readInt16LE(24_000 * 4) - 195) <= 1);
		} finally { await reopened.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});
