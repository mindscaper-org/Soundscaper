/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { inspectTracktionReply } from '../../../desktop/tracktion-peer-contract.ts';
import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import type { TracktionTrackMix } from '../../../src/soundscaper/tracktion-project-contract.ts';
import { waveData, wavFixture } from './wave_fixture.ts';
import './paste_automation_peer_test.ts';
import './ripple_automation_peer_test.ts';

const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
if (!executable) throw new Error('Run the Tracktion automation test through CTest.');

test('Tracktion gain and pan curves render, persist and ripple with track edits', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-automation-'));
	const exchangeDirectory = join(root, 'exchange');
	const projectDirectory = join(root, 'project');
	const asset = 'c'.repeat(32);
	const launch = { executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), clipboardDirectory: join(root, 'clipboard') };
	try {
		await mkdir(join(exchangeDirectory, 'input'), { recursive: true });
		await mkdir(join(exchangeDirectory, 'output'));
		await writeFile(join(exchangeDirectory, 'input', `${asset}.wav`), wavFixture(24_576));
		const peer = launchTracktionPeer({ ...launch, mode: 'create', sampleRate: 48_000 });
		let trackId: string;
		try {
			const [track] = (await peer.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			trackId = track.id;
			const base = { trackId, parameter: 'gainDb' } as const;
			const empty = await peer.request({ ...base, kind: 'trackAutomation', revision: 0, offset: 0 });
			assert.deepEqual(empty.points, []);
			await peer.request({ kind: 'importFile', trackId, revision: 0, asset, name: 'Tone', start: 0 });
			const gain = [
				{ frame: 0, value: 0, curve: 1 }, { frame: 8_192, value: -12, curve: 0 },
			];
			const pan = [
				{ frame: 0, value: 0, curve: 1 }, { frame: 16_384, value: 1, curve: 0 },
			];
			let revision = 1;
			for (const [parameter, points] of [['gainDb', gain], ['pan', pan]] as const) {
				for (const point of points) {
					const edit = await peer.request({ kind: 'setAutomationPoint', trackId, parameter, revision, index: null, ...point });
					revision = edit.revision;
				}
			}
			await assert.rejects(peer.request({ ...base, kind: 'setAutomationPoint', revision, index: null, ...gain[0]! }), /already exists/u);
			const removed = await peer.request({ ...base, kind: 'removeAutomationPoint', revision, index: 1 });
			assert.equal((await peer.request({ ...base, kind: 'trackAutomation', revision: removed.revision, offset: 0 })).points.length, 1);
			const undone = await peer.request({ kind: 'undo', revision: removed.revision });
			assert.deepEqual(undone, { revision: removed.revision + 1, itemId: null, timelineUnchanged: true,
				history: { canUndo: true, canRedo: true } });
			const redone = await peer.request({ kind: 'redo', revision: undone.revision });
			assert.deepEqual(redone, { revision: undone.revision + 1, itemId: null, timelineUnchanged: true,
				history: { canUndo: true, canRedo: false } });
			const restored = await peer.request({ kind: 'undo', revision: redone.revision });
			revision = restored.revision;
			await peer.request({ kind: 'render', revision, asset, start: 0, end: 24_576 });
			const pcm = waveData(await readFile(join(exchangeDirectory, 'output', `${asset}.wav`)));
			assert.equal(pcm.readInt16LE(4 * 4_096), 4096);
			assert.ok(Math.abs(pcm.readInt16LE(4 * 12_288) - 1029) <= 2);
			assert.ok(Math.abs(pcm.readInt16LE(4 * 20_480)) <= 2);
			assert.ok(pcm.readInt16LE(4 * 20_480 + 2) < -500);
			const explicitMix = await peer.request({ kind: 'trackMix', trackId, revision });
			assert.equal(explicitMix.gainDb, 0);
			assert.equal(explicitMix.pan, 0);
			const muted = await peer.request({ ...explicitMix, kind: 'setTrackMix', trackId, revision, muted: true });
			const unmuted = await peer.request({ kind: 'undo', revision: muted.revision });
			assert.equal(unmuted.timelineUnchanged, true);
			revision = unmuted.revision;
			assert.deepEqual(await peer.request({ kind: 'trackMix', trackId, revision }), explicitMix);
			await peer.request({ kind: 'copyRange', trackId, revision, mode: 'track', start: 0, end: 1_024 });
			const inserted = await peer.request({ kind: 'pasteRange', trackId, revision, mode: 'insertTracks', start: 2_048 });
			const expanded = await peer.request({ ...base, kind: 'trackAutomation', revision: inserted.revision, offset: 0 });
			assert.equal(expanded.points.at(-1)?.frame, 9_216);
			const undoneRipple = await peer.request({ kind: 'undo', revision: inserted.revision });
			assert.deepEqual(undoneRipple, { revision: inserted.revision + 1, itemId: null });
			revision = undoneRipple.revision;
			await peer.request({ kind: 'deleteRange', trackId, revision, mode: 'track', start: 2_048, end: 4_096 });
			const shifted = await peer.request({ ...base, kind: 'trackAutomation', revision: revision + 1, offset: 0 });
			assert.equal(shifted.points.at(-1)?.frame, 6_144);
			await peer.request({ kind: 'undo', revision: revision + 1 });
			await peer.request({ kind: 'save', revision: revision + 2 });
		} finally { await peer.close(); }
		const reopened = launchTracktionPeer({ ...launch, mode: 'open' });
		try {
			const lane = await reopened.request({ kind: 'trackAutomation', trackId, parameter: 'gainDb', revision: 0, offset: 0 });
			assert.equal(lane.points.at(-1)?.frame, 8_192);
			assert.ok(Math.abs((lane.points.at(-1)?.value ?? 0) + 12) < 0.001);
		} finally { await reopened.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('Tracktion mixer Apply preserves a saved pan unless the pan value changes', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-mixer-pan-'));
	const exchangeDirectory = join(root, 'exchange');
	const projectDirectory = join(root, 'project');
	const edit = join(projectDirectory, 'project.tracktionedit');
	const input = join(exchangeDirectory, 'input');
	const output = join(exchangeDirectory, 'output');
	const launch = { executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state') };
	const wave = wavFixture(4_800);
	for (let sample = 44; sample < wave.length; sample += 2) wave.writeInt16LE(12_000, sample);
	const asset = 'a'.repeat(32);
	let outputIndex = 0;
	const render = async (peer: ReturnType<typeof launchTracktionPeer>, revision: number) => {
		const token = (++outputIndex).toString(16).repeat(32);
		await peer.request({ kind: 'render', revision, asset: token });
		return waveData(await readFile(join(output, `${token}.wav`)));
	};
	const stereoAtMiddle = (pcm: Buffer): [number, number] => [pcm.readInt16LE(9_600), pcm.readInt16LE(9_602)];
	try {
		await Promise.all([mkdir(input, { recursive: true }), mkdir(output, { recursive: true })]);
		await writeFile(join(input, `${asset}.wav`), wave);
		const created = launchTracktionPeer({ ...launch, mode: 'create', sampleRate: 48_000 });
		let trackId: string;
		try {
			const [track] = (await created.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			trackId = track.id;
			await created.request({ kind: 'importFile', trackId, revision: 0, asset, name: 'Stereo', start: 0 });
			await created.request({ kind: 'save', revision: 1 });
		} finally { await created.close(); }
		const original = await readFile(edit, 'utf8');
		const authored = original.replace(/(<TRACK\b.*?)(<PLUGIN\b[^>]*\btype="volume"[^>]*?)(\s*\/?>)/su,
			(_tag, track: string, plugin: string, close: string) => `${track}${plugin.replace(/\s+pan="[^"]*"/u, '')} pan="0.004"${close}`);
		assert.notEqual(authored, original);
		await writeFile(edit, authored);
		const peer = launchTracktionPeer({ ...launch, mode: 'open' });
		const mix = { kind: 'trackMix', trackId } as const;
		const apply = { kind: 'setTrackMix', trackId } as const;
		let initialPcm: Buffer;
		let initialMix: TracktionTrackMix;
		try {
			initialMix = await peer.request({ ...mix, revision: 0 });
			assert.ok(initialMix.pan > 0.003 && initialMix.pan < 0.005);
			initialPcm = await render(peer, 0);
			assert.deepEqual(stereoAtMiddle(initialPcm), [11_952, 12_047]);
			assert.deepEqual(await peer.request({ ...apply, ...initialMix, revision: 0 }), {
				revision: 0, itemId: null, history: { canUndo: false, canRedo: false },
			});
			assert.equal((await peer.request({ kind: 'project', offset: 0 })).canUndo, false);
			assert.deepEqual(await render(peer, 0), initialPcm);
			const muted = await peer.request({ ...apply, ...initialMix, revision: 0, muted: true });
			assert.deepEqual(await peer.request({ ...mix, revision: muted.revision }), { ...initialMix, muted: true });
			assert.deepEqual(await render(peer, muted.revision), Buffer.alloc(initialPcm.length));
			const unmuted = await peer.request({ kind: 'undo', revision: muted.revision });
			assert.deepEqual(await peer.request({ ...mix, revision: unmuted.revision }), initialMix);
			const lowered = await peer.request({ ...apply, ...initialMix, revision: unmuted.revision, gainDb: -6 });
			const quieterMix = await peer.request({ ...mix, revision: lowered.revision });
			assert.equal(quieterMix.pan, initialMix.pan);
			const lowerPcm = await render(peer, lowered.revision);
			const [quietLeft, quietRight] = stereoAtMiddle(lowerPcm);
			assert.ok(Math.abs(quietLeft - 5_990) <= 1 && Math.abs(quietRight - 6_038) <= 1);
			const regained = await peer.request({ kind: 'undo', revision: lowered.revision });
			const loweredAgain = await peer.request({ kind: 'redo', revision: regained.revision });
			assert.deepEqual(await render(peer, loweredAgain.revision), lowerPcm);
			const originalGain = await peer.request({ kind: 'undo', revision: loweredAgain.revision });
			const centred = await peer.request({ ...apply, ...initialMix, revision: originalGain.revision, pan: 0.003 });
			assert.equal((await peer.request({ ...mix, revision: centred.revision })).pan, 0);
			assert.deepEqual(stereoAtMiddle(await render(peer, centred.revision)), [12_000, 12_000]);
			const restated = await peer.request({ kind: 'undo', revision: centred.revision });
			assert.deepEqual(await peer.request({ ...mix, revision: restated.revision }), initialMix);
			await peer.request({ kind: 'save', revision: restated.revision });
		} finally { await peer.close(); }
		const reopened = launchTracktionPeer({ ...launch, mode: 'open' });
		try {
			assert.deepEqual(await reopened.request({ ...mix, revision: 0 }), initialMix);
			assert.deepEqual(await render(reopened, 0), initialPcm);
		} finally { await reopened.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('Tracktion preserves imported clip fades through track moves and history', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-auto-crossfade-'));
	const exchangeDirectory = join(root, 'exchange');
	const projectDirectory = join(root, 'project');
	const edit = join(projectDirectory, 'project.tracktionedit');
	const output = join(exchangeDirectory, 'output');
	const source = 'a'.repeat(32);
	const launch = { executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state') };
	try {
		await Promise.all([mkdir(join(exchangeDirectory, 'input'), { recursive: true }), mkdir(output, { recursive: true })]);
		await writeFile(join(exchangeDirectory, 'input', `${source}.wav`), wavFixture(9_600));
		const created = launchTracktionPeer({ ...launch, mode: 'create', sampleRate: 48_000 });
		let dryId: string;
		let destination: string;
		try {
			const [track] = (await created.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			const second = await created.request({ kind: 'addTrack', revision: 0, name: 'Separate lane' });
			assert.ok(second.itemId);
			destination = second.itemId;
			await created.request({ kind: 'importFile', revision: 1, trackId: track.id, asset: source, name: 'Fade clip', start: 0 });
			const dry = await created.request({ kind: 'importFile', revision: 2, trackId: track.id, asset: source, name: 'Dry clip', start: 4_800 });
			assert.ok(dry.itemId);
			dryId = dry.itemId;
			await created.request({ kind: 'save', revision: 3 });
		} finally { await created.close(); }
		const original = await readFile(edit, 'utf8');
		const authored = original.replace(/(<AUDIOCLIP\b[^>]*\bname="Fade clip"[^>]*)(>)/u, '$1 autoCrossfade="1" fadeOut="0.075"$2');
		assert.notEqual(authored, original);
		await writeFile(edit, authored);
		let peer = launchTracktionPeer({ ...launch, mode: 'open' });
		const mix = async (revision: number, asset: string) => {
			await peer.request({ kind: 'render', revision, asset, start: 0, end: 14_400 });
			return waveData(await readFile(join(output, `${asset}.wav`)));
		};
		try {
			const overlap = await mix(0, '1'.repeat(32));
			assert.equal(overlap.length, 57_600);
			await peer.request({ kind: 'moveClip', revision: 0, clipId: dryId, trackId: destination, start: 4_800 });
			const separate = await mix(1, '2'.repeat(32));
			const audible = separate.readInt16LE(4 * 7_200);
			assert.ok(audible > 4_096 && audible < 8_192, `manual fade midpoint was ${audible}`);
			await peer.request({ kind: 'undo', revision: 1 });
			assert.deepEqual(await mix(2, '3'.repeat(32)), overlap);
			await peer.request({ kind: 'redo', revision: 2 });
			await peer.request({ kind: 'save', revision: 3 });
			await peer.close();
			peer = launchTracktionPeer({ ...launch, mode: 'open' });
			assert.deepEqual(await mix(0, '4'.repeat(32)), separate);
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('Tracktion returns the ordered automation point index across pages and unchanged updates', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-automation-order-'));
	const exchangeDirectory = join(root, 'exchange');
	try {
		await mkdir(exchangeDirectory);
		const peer = launchTracktionPeer({ executable, exchangeDirectory, projectDirectory: join(root, 'project'),
			stateDirectory: join(root, 'state'), mode: 'create', sampleRate: 48_000 });
		try {
			const [track] = (await peer.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			const lane = { trackId: track.id, parameter: 'pan' } as const;
			const point = { ...lane, kind: 'setAutomationPoint', value: -0.5, curve: 0 } as const;
			const history = { canUndo: true, canRedo: false };
			for (let index = 0; index <= 32; index += 1) {
				const added = await peer.request({ ...point, revision: index, index: null, frame: index * 128 });
				assert.deepEqual(added, { revision: index + 1, itemId: null, pointIndex: index, history });
			}
			const moved = await peer.request({ ...point, revision: 33, index: 0, frame: 4097 });
			assert.deepEqual(moved, { revision: 34, itemId: null, pointIndex: 32, history });
			const last = await peer.request({ ...lane, kind: 'trackAutomation', revision: moved.revision, offset: 32 });
			assert.deepEqual(last.points, [{ frame: 4097, value: -0.5, curve: 0 }]);
			const same = await peer.request({ ...point, revision: 34, index: 32, frame: 4097 });
			assert.deepEqual(same, moved);
			const updated = await peer.request({ ...point, revision: 34, index: 32, frame: 4097, value: -0.25 });
			assert.deepEqual(updated, { revision: 35, itemId: null, pointIndex: 32, history });
			const returned = await peer.request({ ...point, revision: 35, index: 32, frame: 0 });
			assert.deepEqual(returned, { revision: 36, itemId: null, pointIndex: 0, history });
			const first = await peer.request({ ...lane, kind: 'trackAutomation', revision: returned.revision, offset: 0 });
			assert.deepEqual(first.points[0], { frame: 0, value: -0.5, curve: 0 });
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('the peer validates the point index and the revision in automation replies', () => {
	const point = { kind: 'setAutomationPoint', parameter: 'pan', trackId: '1', revision: 3,
		index: 0, frame: 32, value: 0, curve: 0 } as const;
	const changed = { revision: 4, itemId: null, pointIndex: 1 } as const;
	const read = (value: unknown) => inspectTracktionReply({ ok: true, value }, point);
	assert.deepEqual(read(changed), changed);
	const withHistory = { ...changed, history: { canUndo: true, canRedo: false } };
	assert.deepEqual(read(withHistory), withHistory);
	assert.throws(() => read({ ...changed, history: { canUndo: true, canRedo: 0 } }), /invalid.*history/iu);
	assert.throws(() => read({ ...changed, pointIndex: -1 }), /integer/u);
	assert.throws(() => read({ ...changed, revision: 3 }), /unchanged automation point/u);
	assert.throws(() => read({ ...changed, revision: 5 }), /invalid revision/u);
	const clear = { kind: 'clearAutomation', parameter: 'pan', trackId: '1', revision: 3 } as const;
	assert.deepEqual(inspectTracktionReply({ ok: true, value: { revision: 4, itemId: null } }, clear), { revision: 4, itemId: null });
	assert.throws(() => inspectTracktionReply({ ok: true, value: changed }, clear), /unsupported field/u);
});

test('the peer only admits timeline reuse for an applied Undo or Redo with history flags', () => {
	const undo = { kind: 'undo', revision: 3 } as const;
	const applied = { revision: 4, itemId: null, timelineUnchanged: true, history: { canUndo: true, canRedo: true } };
	const read = (value: unknown) => inspectTracktionReply({ ok: true, value }, undo);
	assert.deepEqual(read(applied), applied);
	assert.throws(() => read({ ...applied, revision: 3 }), /history timeline acknowledgement/u);
	assert.throws(() => read({ revision: 4, itemId: null, timelineUnchanged: true }), /history timeline acknowledgement/u);
	assert.throws(() => inspectTracktionReply({ ok: true, value: applied }, { kind: 'save', revision: 3 }), /unsupported field/u);
});

test('Tracktion point insertion respects non-aligned saved point frames and moved indices', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-saved-automation-order-'));
	const projectDirectory = join(root, 'project');
	const launch = { executable, projectDirectory, exchangeDirectory: root, stateDirectory: join(root, 'state') };
	try {
		const created = launchTracktionPeer({ ...launch, mode: 'create', sampleRate: 48_000 });
		let trackId: string;
		try {
			const [track] = (await created.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			trackId = track.id;
			for (const [revision, frame] of [48, 96, 144].entries()) {
				await created.request({ kind: 'setAutomationPoint', trackId, parameter: 'gainDb',
					revision, index: null, frame, value: -6, curve: 0 });
			}
			await created.request({ kind: 'save', revision: 3 });
		} finally { await created.close(); }
		const file = join(projectDirectory, 'project.tracktionedit');
		const edit = await readFile(file, 'utf8');
		const [first, second, third, extra] = [...edit.matchAll(/<POINT\s[^>]*\/>/gu)].map(([point]) => point);
		assert.ok(first && second && third && !extra);
		const nonAligned = second.replace(/\bt="[^"]+"/u, 't="0.002004"');
		assert.notEqual(nonAligned, second);
		await writeFile(file, edit.replace(second, nonAligned));
		const reopened = launchTracktionPeer({ ...launch, mode: 'open' });
		try {
			const lane = { trackId, parameter: 'gainDb' } as const;
			const page = async (revision: number) => (await reopened.request({ ...lane, kind: 'trackAutomation', revision, offset: 0 })).points.map(({ frame }) => frame);
			assert.deepEqual(await page(0), [48, 96, 144]);
			const point = { ...lane, kind: 'setAutomationPoint', index: null, value: -9, curve: 0 } as const;
			await assert.rejects(reopened.request({ ...point, revision: 0, frame: 96 }), /already exists/u);
			const applied = await reopened.request({ ...point, revision: 0, frame: 120 });
			assert.equal(applied.pointIndex, 2);
			assert.deepEqual(await page(applied.revision), [48, 96, 120, 144]);
			const moved = await reopened.request({ ...point, revision: applied.revision, index: 0, frame: 132 });
			assert.equal(moved.pointIndex, 2);
			assert.deepEqual(await page(moved.revision), [96, 120, 132, 144]);
			const undone = await reopened.request({ kind: 'undo', revision: moved.revision });
			assert.deepEqual(await page(undone.revision), [48, 96, 120, 144]);
		} finally { await reopened.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});
