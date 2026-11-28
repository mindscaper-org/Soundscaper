/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { launchTracktionPeer, type TracktionLaunch } from '../../../desktop/tracktion-peer.ts';
import { waveData, wavFixture } from './wave_fixture.ts';

const sourceFrames = 48_000;
const splitFrame = 18_037;
const cases = [
	{ name: 'static pitch shift', pitch: 12, speed: 1, offset: 0, start: 0, furtherEdits: true },
	{ name: 'pitch shift after a source offset', pitch: -7, speed: 1, offset: 1_536, start: 4_096, furtherEdits: false },
	{ name: 'uniform time stretch', pitch: 0, speed: 1.25, offset: 0, start: 0, furtherEdits: false },
	{ name: 'plain audio', pitch: 0, speed: 1, offset: 0, start: 0, furtherEdits: false },
] as const;

type StretchCase = typeof cases[number];
type StretchPeer = ReturnType<typeof launchTracktionPeer>;
interface StretchFixture {
	readonly peer: StretchPeer;
	readonly trackId: string;
	readonly clipId: string;
	readonly end: number;
	readonly files: Omit<TracktionLaunch, 'mode'> & { readonly clipboardDirectory: string };
	render: (peer: StretchPeer, revision: number, endFrame?: number) => Promise<Buffer>;
}

for (const fixture of cases) void test(`Tracktion Split preserves rendered audio for ${fixture.name}`, async () => {
	const { start, offset, furtherEdits } = fixture;
	await withStretchFixture(fixture, async ({ peer, trackId, clipId, end, render }) => {
		let renderEnd = end;
		const before = await render(peer, 0);
		assert.ok(before.subarray((start + 10_000) * 4, (start + 12_000) * 4).some(sample => sample !== 0));
		const frame = start + splitFrame;
		const split = await peer.request({ kind: 'split', clipId, revision: 0, frame });
		const { clips } = await peer.request({ kind: 'clips', offset: 0, trackId, revision: split.revision });
		assert.deepEqual(clips.map(clip => [clip.start, clip.end, clip.sourceOffset]), [
			[start, frame, offset], [frame, end, offset + splitFrame],
		]);
		assert.equal((await render(peer, split.revision)).equals(before), true, 'A split must retain both audible portions of the same processing window');
		const undone = await peer.request({ kind: 'undo', revision: split.revision });
		assert.equal((await render(peer, undone.revision)).equals(before), true);
		const redone = await peer.request({ kind: 'redo', revision: undone.revision });
		assert.equal((await render(peer, redone.revision)).equals(before), true);
		let revision: number = redone.revision;
		let expected = before;
		if (furtherEdits) {
			assert.ok(split.itemId);
			const repeatedAt = frame + 11_967;
			const repeated = await peer.request({ kind: 'split', clipId: split.itemId, revision, frame: repeatedAt });
			assert.equal((await render(peer, repeated.revision)).equals(before), true);
			const keptStart = frame + 539;
			const trimmed = await peer.request({ kind: 'trim', clipId: split.itemId, revision: repeated.revision, start: keptStart, end: repeatedAt });
			const moveStart = end + 4_096;
			const moved = await peer.request({ kind: 'moveClip', clipId: split.itemId, trackId, revision: trimmed.revision, start: moveStart });
			renderEnd = moveStart + repeatedAt - keptStart;
			expected = Buffer.alloc(renderEnd * 4);
			before.copy(expected, 0, 0, frame * 4);
			before.copy(expected, repeatedAt * 4, repeatedAt * 4);
			before.copy(expected, moveStart * 4, keptStart * 4, repeatedAt * 4);
			assert.equal((await render(peer, moved.revision, renderEnd)).equals(expected), true, 'A later trim and move preserve the audible source interval');
			revision = moved.revision;
		}
		return { expected, renderEnd, revision };
	});
});

for (const fixture of cases) void test(`Tracktion Trim preserves rendered audio for ${fixture.name}`, async () => {
	const { start, offset } = fixture;
	await withStretchFixture(fixture, async ({ peer, trackId, clipId, end, render }) => {
		const before = await render(peer, 0);
		assert.ok(before.subarray((start + 10_000) * 4, (start + 12_000) * 4).some(sample => sample !== 0));
		let revision: number = 0;
		for (const [first, last] of [[start + 18_037, end], [start, end - 9121], [start + 997, end - 3333]] as const) {
			const trimmed = await peer.request({ kind: 'trim', clipId, revision, start: first, end: last });
			const { clips } = await peer.request({ kind: 'clips', offset: 0, trackId, revision: trimmed.revision });
			assert.deepEqual(clips.map(clip => [clip.start, clip.end, clip.sourceOffset]), [[first, last, offset + first - start]]);
			const expected = Buffer.alloc(last * 4);
			before.copy(expected, first * 4, first * 4, last * 4);
			assert.equal((await render(peer, trimmed.revision, last)).equals(expected), true, 'Trim retains every surviving sample');
			const undone = await peer.request({ kind: 'undo', revision: trimmed.revision });
			assert.equal((await render(peer, undone.revision)).equals(before), true);
			const redone = await peer.request({ kind: 'redo', revision: undone.revision });
			assert.equal((await render(peer, redone.revision, last)).equals(expected), true);
			revision = (await peer.request({ kind: 'undo', revision: redone.revision })).revision;
		}
		const first = start + 18_037;
		const result = await peer.request({ kind: 'trim', clipId, revision, start: first, end });
		const expected = Buffer.alloc(before.byteLength);
		before.copy(expected, first * 4, first * 4);
		return { expected, renderEnd: end, revision: result.revision };
	});
});

const pastes = [
	{ fixture: cases[0], operation: 'copyRange', first: 18_037, tail: 2_000 },
	{ fixture: cases[1], operation: 'cutRange', first: 18_037, tail: 2_000 },
	{ fixture: cases[2], operation: 'copyRange', first: 997, tail: 3_333 },
	{ fixture: cases[0], operation: 'copyRange', first: 0, tail: 0 },
	{ fixture: cases[3], operation: 'copyRange', first: 18_037, tail: 2_000 },
] as const;
for (const { fixture, operation, first, tail } of pastes) {
	const label = operation === 'cutRange' ? 'Cut' : 'Copy';
	const selection = first || tail ? 'partial' : 'whole';
	void test(`Tracktion ${label} then Paste retains a ${selection} clip with ${fixture.name}`, async () => {
		await withStretchFixture(fixture, async ({ peer, trackId, end, render }) => {
			const from = fixture.start + first;
			const until = end - tail;
			const destination = end + 8192;
			const renderEnd = destination + until - from;
			const original = await render(peer, 0);
			const selected = original.subarray(from * 4, until * 4);
			assert.ok(selected.some(sample => sample !== 0));
			const copied = await peer.request({ kind: operation, mode: 'leaveGap', trackId, revision: 0, start: from, end: until });
			const beforePaste = await render(peer, copied.revision, renderEnd);
			const pasted = await peer.request({ kind: 'pasteRange', mode: 'overlap', trackId, revision: copied.revision, start: destination });
			const expected = Buffer.from(beforePaste);
			selected.copy(expected, destination * 4);
			assert.equal((await render(peer, pasted.revision, renderEnd)).equals(expected), true, 'Paste retains the original processing of the selected samples');
			const { clips } = await peer.request({ kind: 'clips', offset: 0, trackId, revision: pasted.revision });
			const retained = clips.find(clip => clip.start === destination);
			assert.equal(retained?.end, renderEnd);
			assert.equal(retained?.sourceOffset, fixture.offset + first);
			const undone = await peer.request({ kind: 'undo', revision: pasted.revision });
			assert.equal((await render(peer, undone.revision, renderEnd)).equals(beforePaste), true);
			const redone = await peer.request({ kind: 'redo', revision: undone.revision });
			assert.equal((await render(peer, redone.revision, renderEnd)).equals(expected), true);
			return { expected, renderEnd, revision: redone.revision };
		});
	});
}

void test('Tracktion Paste keeps a fractional stretched tail on the 44.1 kHz destination grid', async () => {
	await withStretchFixture(cases[0], async ({ peer, trackId, end, render, files }) => {
		const original = await render(peer, 0);
		const sampleRate = 44_100;
		const selected = 18_037;
		const start = 2 * sampleRate;
		const finish = start + Math.round((end - selected) * sampleRate / sourceFrames);
		const sourceOffset = Math.round(selected * sampleRate / sourceFrames);
		const copy = (from: number, to: number) => peer.request({ kind: 'copyRange', mode: 'leaveGap',
			trackId, revision: 0, start: from, end: to });
		const projectDirectory = join(files.projectDirectory, '..', 'cross-rate');
		const destination = { ...files, projectDirectory, stateDirectory: join(files.stateDirectory, '..', 'cross-rate-state') };
		await copy(0, end);
		const created = launchTracktionPeer({ ...destination, mode: 'create', sampleRate });
		let destinationTrack: string;
		try {
			const { tracks: [track] } = await created.request({ kind: 'project', offset: 0 });
			assert.ok(track);
			destinationTrack = track.id;
			const whole = await created.request({ kind: 'pasteRange', revision: 0, mode: 'overlap', trackId: destinationTrack, start: start - sourceOffset });
			await created.request({ kind: 'save', revision: whole.revision });
		} finally { await created.close(); }

		// The whole reference clip starts off the destination grid so the
		// direct Trim selects the identical source-time interval as Paste.
		const edit = join(projectDirectory, 'project.tracktionedit');
		const xml = await readFile(edit, 'utf8');
		const startTime = start / sampleRate - selected / sourceFrames;
		const authored = xml.replace(/(<AUDIOCLIP\b[^>]*?\bstart=")[^"]+(")/u,
			(_match, prefix: string, suffix: string) => prefix + startTime.toPrecision(17) + suffix);
		assert.notEqual(authored, xml);
		await writeFile(edit, authored);
		const target = launchTracktionPeer({ ...destination, mode: 'open' });
		let expected: Buffer;
		try {
			const clips = { kind: 'clips', trackId: destinationTrack, offset: 0 } as const;
			const [whole] = (await target.request({ ...clips, revision: 0 })).clips;
			assert.ok(whole);
			assert.equal(whole.end, finish);
			const direct = await target.request({ kind: 'trim', revision: 0, clipId: whole.id, start, end: finish });
			expected = await render(target, direct.revision, finish);
			assert.ok(expected.subarray(start * 4).some(sample => sample !== 0));
			const removed = await target.request({ kind: 'deleteClip', revision: direct.revision, clipId: whole.id });
			await copy(selected, end);
			const selection = join(files.clipboardDirectory, 'selection.xml');
			const originalClipboard = await readFile(selection, 'utf8');
			assert.doesNotMatch(originalClipboard, /SOUNDSCAPERSTRETCHSPAN/u);
			const pasted = await target.request({ kind: 'pasteRange', revision: removed.revision, mode: 'overlap', trackId: destinationTrack, start });
			const [retained] = (await target.request({ ...clips, revision: pasted.revision })).clips;
			assert.deepEqual([retained?.start, retained?.end, retained?.sourceOffset], [start, finish, sourceOffset]);
			assert.equal((await render(target, pasted.revision, finish)).equals(expected), true);
			assert.equal(await readFile(selection, 'utf8'), originalClipboard);
			await target.request({ kind: 'save', revision: pasted.revision });
		} finally { await target.close(); }
		const reopened = launchTracktionPeer({ ...destination, mode: 'open' });
		try { assert.equal((await render(reopened, 0, finish)).equals(expected), true); }
		finally { await reopened.close(); }
		return { expected: original, renderEnd: end, revision: 0 };
	});
});

async function withStretchFixture(
	{ pitch, speed, offset, start }: StretchCase,
	exercise: (fixture: StretchFixture) => Promise<{ expected: Buffer; renderEnd: number; revision: number }>,
): Promise<void> {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-split-stretch-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const input = join(exchangeDirectory, 'input');
	const output = join(exchangeDirectory, 'output');
	const edit = join(projectDirectory, 'project.tracktionedit');
	const source = 'a'.repeat(32);
	const mixAsset = 'b'.repeat(32);
	const wave = join(output, mixAsset + '.wav');
	const options = {
		executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), clipboardDirectory: join(root, 'clipboard'),
	};
	const duration = Math.floor((sourceFrames - offset) / speed);
	const end = start + duration;
	const render = async (peer: ReturnType<typeof launchTracktionPeer>, revision: number, endFrame = end) => {
		await rm(wave, { force: true });
		await peer.request({ kind: 'render', asset: mixAsset, revision, start: 0, end: endFrame });
		return waveData(await readFile(wave));
	};
	try {
		await Promise.all([mkdir(input, { recursive: true }), mkdir(output, { recursive: true })]);
		const original = wavFixture(sourceFrames);
		for (let frame = 0; frame < sourceFrames; ++frame) {
			const sample = Math.round(Math.sin(frame * Math.PI / 24) * 8_192);
			original.writeInt16LE(sample, 44 + frame * 4);
			original.writeInt16LE(Math.round(-sample / 2), 46 + frame * 4);
		}
		await writeFile(join(input, source + '.wav'), original);
		const created = launchTracktionPeer({ ...options, mode: 'create', sampleRate: 48_000 });
		let trackId: string;
		let clipId: string;
		try {
			const { tracks: [track] } = await created.request({ kind: 'project', offset: 0 });
			assert.ok(track);
			trackId = track.id;
			const imported = await created.request({ kind: 'import', revision: 0, trackId, asset: source, start, sourceOffset: offset, frames: duration, name: 'Tone' });
			assert.ok(imported.itemId);
			clipId = imported.itemId;
			await created.request({ kind: 'save', revision: imported.revision });
		} finally { await created.close(); }
		if (pitch || speed !== 1) {
			const xml = await readFile(edit, 'utf8');
			const authored = xml.replace(/<AUDIOCLIP\b[^>]*>/u, tag => {
				const unchanged = tag.replace(/\s+(?:speed|pitchChange|elastiqueMode)="[^"]*"/gu, '');
				return unchanged.slice(0, -1) + ` speed="${speed}" pitchChange="${pitch}" elastiqueMode="15">`;
			});
			assert.notEqual(authored, xml);
			await writeFile(edit, authored);
		}

		const peer = launchTracktionPeer({ ...options, mode: 'open' });
		let proof: Awaited<ReturnType<typeof exercise>>;
		try {
			proof = await exercise({ peer, trackId, clipId, end, render, files: options });
			await peer.request({ kind: 'save', revision: proof.revision });
		} finally { await peer.close(); }
		const reopened = launchTracktionPeer({ ...options, mode: 'open' });
		try { assert.equal((await render(reopened, 0, proof.renderEnd)).equals(proof.expected), true); }
		finally { await reopened.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
}
