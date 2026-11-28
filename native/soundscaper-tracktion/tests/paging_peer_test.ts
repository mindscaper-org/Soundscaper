/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { inspectTracktionReply } from '../../../desktop/tracktion-peer-contract.ts';
import type { TracktionClipPage, TracktionEditResult, TracktionProjectPage } from '../../../src/soundscaper/tracktion-project-contract.ts';
import { waveData, wavFixture } from './wave_fixture.ts';

const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
if (!executable) throw new Error('Run the peer test through CTest.');

const asset = '0123456789abcdef'.repeat(2);

test('a full Tracktion clip lane refuses recording or splitting and can split after freeing a slot', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-clip-limit-'));
	const exchangeDirectory = join(root, 'exchange');
	const launch = { executable, exchangeDirectory, projectDirectory: join(root, 'project'), stateDirectory: join(root, 'settings') };
	const source = wavFixture();
	try {
		await mkdir(join(exchangeDirectory, 'input'), { recursive: true });
		await mkdir(join(exchangeDirectory, 'output'));
		await writeFile(join(exchangeDirectory, 'input', `${asset}.wav`), source);
		const peer = launchTracktionPeer({ ...launch, mode: 'create', sampleRate: 48_000 });
		let trackId: string;
		let expected: TracktionClipPage['clips'];
		try {
			const project = { kind: 'project', offset: 0 } as const;
			const [track] = (await peer.request(project)).tracks;
			assert.ok(track);
			trackId = track.id;
			await peer.request({ kind: 'save', revision: 0 });
			const imported = await peer.request({ kind: 'importFile', trackId, revision: 0, asset, name: 'Unsaved audio', start: 0 });
			assert.ok(imported.itemId);
			const clipId = imported.itemId;
			let revision = imported.revision;
			for (let index = 1; index < 1500; index += 1) {
				({ revision } = await peer.request({ kind: 'duplicateClip', revision, trackId, clipId, start: index * 64 }));
			}
			({ revision } = await peer.request({ kind: 'addTrack', revision, name: 'Redo witness' }));
			({ revision } = await peer.request({ kind: 'undo', revision }));
			const before = await peer.request(project);
			assert.ok(before.canUndo && before.canRedo);
			const first = await peer.request({ kind: 'clips', trackId, revision, offset: 0 });
			assert.equal(first.clips.length, 256);
			assert.equal(first.nextOffset, 256);
			const clips = await readClipPages(peer, trackId, revision);
			assert.equal(clips.length, 1500);
			const observation = { kind: 'transportObservation' } as const;
			const stopped = await peer.request(observation);
			assert.equal(stopped.recording, false);
			const media = join(launch.projectDirectory, 'media');
			const beforeMedia = await readdir(media);
			await assert.rejects(peer.request({ kind: 'startRecording', revision, trackId, frame: 0 }),
				/Tracktion cannot record onto a full track/u);
			assert.deepEqual(await peer.request(observation), stopped);
			assert.deepEqual(await readdir(media), beforeMedia);
			assert.deepEqual(await peer.request(project), before);
			assert.deepEqual(await readClipPages(peer, trackId, revision), clips);

			const split = { kind: 'split', clipId, frame: 32 } as const;
			await assert.rejects(peer.request({ ...split, revision }), /Tracktion (?:refused|session)/u);
			assert.deepEqual(await peer.request(project), before);
			assert.deepEqual(await readClipPages(peer, trackId, revision), clips);

			({ revision } = await peer.request({ kind: 'redo', revision }));
			assert.equal((await peer.request(project)).tracks[1]?.name, 'Redo witness');
			({ revision } = await peer.request({ kind: 'undo', revision }));
			const last = clips.at(-1);
			assert.ok(last);
			({ revision } = await peer.request({ kind: 'deleteClip', revision, clipId: last.id }));
			const applied = await peer.request({ ...split, revision });
			assert.ok(applied.itemId);
			expected = await readClipPages(peer, trackId, applied.revision);
			assert.deepEqual(expected.slice(0, 2), [
				{ id: clipId, name: 'Unsaved audio', start: 0, end: 32, sourceOffset: 0 },
				{ id: applied.itemId, name: 'Unsaved audio', start: 32, end: 64, sourceOffset: 32 },
			]);
			assert.deepEqual(applied, { revision: revision + 1, itemId: applied.itemId,
				history: { canUndo: true, canRedo: false },
				splitClips: { left: { clip: expected[0], index: 0 }, right: { clip: expected[1], index: 1 } } });
			assert.deepEqual(expected.slice(2), clips.slice(1, -1));
			await peer.request({ kind: 'save', revision: applied.revision });
		} finally { await peer.close(); }

		const reopened = launchTracktionPeer({ ...launch, mode: 'open' });
		try {
			assert.deepEqual(await readClipPages(reopened, trackId, 0), expected);
			await reopened.request({ kind: 'render', revision: 0, asset, start: 0, end: 64 });
			const pcm = waveData(await readFile(join(exchangeDirectory, 'output', `${asset}.wav`)));
			assert.deepEqual(pcm, waveData(source));
		} finally { await reopened.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

async function readClipPages(peer: ReturnType<typeof launchTracktionPeer>, trackId: string, revision: number) {
	const clips: TracktionClipPage['clips'][number][] = [];
	for (let offset: number | null = 0; offset !== null;) {
		const page: TracktionClipPage = await peer.request({ kind: 'clips', trackId, revision, offset });
		clips.push(...page.clips);
		offset = page.nextOffset;
	}
	return clips;
}

test('Tracktion import, trim, move and duplicate acknowledge the clip and its ordered position', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-trim-reply-'));
	const exchangeDirectory = join(root, 'exchange');
	try {
		await mkdir(join(exchangeDirectory, 'input'), { recursive: true });
		await writeFile(join(exchangeDirectory, 'input', `${asset}.wav`), wavFixture());
		const peer = launchTracktionPeer({ executable, mode: 'create', sampleRate: 48_000, exchangeDirectory,
			projectDirectory: join(root, 'project'), stateDirectory: join(root, 'settings') });
		try {
			const [track] = (await peer.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			const trackId = track.id;
			await peer.request({ kind: 'importFile', revision: 0, trackId, asset, name: 'Later', start: 16 });
			const imported = await peer.request({ kind: 'importFile', revision: 1, trackId, asset, name: 'Earlier', start: 0 });
			const clipId = imported.itemId;
			assert.ok(clipId);
			assert.deepEqual(imported, { revision: 2, itemId: clipId, history: { canUndo: true, canRedo: false },
				importedClip: { clip: { id: clipId, name: 'Earlier', start: 0, end: 64, sourceOffset: 0 }, index: 0 } });
			const before = await readClipPages(peer, trackId, 2);
			const trim = { kind: 'trim', clipId, start: 32, end: 63 } as const;
			const result = await peer.request({ ...trim, revision: 2 });
			const clip = { id: clipId, name: 'Earlier', start: 32, end: 63, sourceOffset: 32 };
			assert.deepEqual(result, { revision: 3, itemId: null, history: { canUndo: true, canRedo: false }, trimmedClip: { clip, index: 1 } });
			assert.deepEqual(await readClipPages(peer, trackId, 3), [before[1], clip]);
			assert.deepEqual(await peer.request({ ...trim, revision: 3 }), { revision: 3, itemId: null });
			await peer.request({ kind: 'undo', revision: 3 });
			assert.deepEqual(await readClipPages(peer, trackId, 4), before);
			await peer.request({ kind: 'redo', revision: 4 });
			assert.deepEqual(await readClipPages(peer, trackId, 5), [before[1], clip]);
			const move = { kind: 'moveClip', trackId, clipId, start: 140 } as const;
			const moved = { ...clip, start: 140, end: 171 };
			const history = { canUndo: true, canRedo: false };
			assert.deepEqual(await peer.request({ ...move, revision: 5 }), {
				revision: 6, itemId: null, history, placedClip: { clip: moved, index: 1 },
			});
			assert.deepEqual(await peer.request({ ...move, revision: 6 }), { revision: 6, itemId: null });
			const { itemId: destination } = await peer.request({ kind: 'addTrack', revision: 6, name: 'Destination' });
			assert.ok(destination);
			const copied = await peer.request({ kind: 'duplicateClip', revision: 7, trackId: destination, clipId, start: 50 });
			const copy = { ...clip, id: copied.itemId, start: 50, end: 81 };
			assert.ok(copy.id);
			assert.deepEqual(copied, { revision: 8, itemId: copy.id, history, placedClip: { clip: copy, index: 0 } });
			const transferred = { ...clip, start: 2, end: 33 };
			assert.deepEqual(await peer.request({ ...move, revision: 8, trackId: destination, start: transferred.start }), {
				revision: 9, itemId: null, history, placedClip: { clip: transferred, index: 0 },
			});
			assert.deepEqual(await readClipPages(peer, destination, 9), [transferred, copy]);
			assert.deepEqual(await readClipPages(peer, trackId, 9), [before[1]]);
			assert.deepEqual(await peer.request({
				kind: 'deleteRange', trackId: destination, mode: 'leaveGap', start: 49, end: 82, revision: 9,
			}), { revision: 10, itemId: null, history, removedClipIds: [copy.id] });
			assert.deepEqual(await readClipPages(peer, destination, 10), [transferred]);
			assert.deepEqual(await peer.request({
				kind: 'cutRange', trackId: destination, mode: 'leaveGap', start: 2, end: 33, revision: 10,
			}), { revision: 11, itemId: null, history, removedClipIds: [transferred.id] });
			assert.deepEqual(await readClipPages(peer, destination, 11), []);
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('Tracktion trims the leading edge while keeping the clip’s displayed end frame', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-leading-trim-'));
	const exchangeDirectory = join(root, 'exchange');
	const input = join(exchangeDirectory, 'input');
	const output = join(exchangeDirectory, 'output');
	const launch = { executable, exchangeDirectory, projectDirectory: join(root, 'project'), stateDirectory: join(root, 'settings') };
	const leadAsset = 'a'.repeat(32);
	const mixAsset = 'b'.repeat(32);
	const lead = wavFixture(4_853);
	const source = wavFixture(48_000);
	for (let frame = 0; frame < 48_000; ++frame) {
		source.writeInt16LE((frame % 512) * 20 - 4_000, 44 + frame * 4);
		source.writeInt16LE((frame % 321) * 21 - 1_000, 46 + frame * 4);
	}
	const originalStart = 4_853;
	const keptStart = 5_000;
	const unchangedEnd = 52_853;
	const sourceOffset = keptStart - originalStart;
	try {
		await mkdir(input, { recursive: true });
		await mkdir(output);
		await writeFile(join(input, `${leadAsset}.wav`), lead);
		await writeFile(join(input, `${asset}.wav`), source);
		const peer = launchTracktionPeer({ ...launch, mode: 'create', sampleRate: 48_000 });
		let trackId: string;
		let expected: TracktionClipPage['clips'];
		try {
			const [track] = (await peer.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			trackId = track.id;
			await peer.request({ kind: 'importFile', revision: 0, trackId, asset: leadAsset, name: 'Lead', start: 0 });
			const { itemId: clipId } = await peer.request({ kind: 'importFile', revision: 1, trackId, asset, name: 'Second', start: originalStart });
			assert.ok(clipId);
			const before = await readClipPages(peer, trackId, 2);
			assert.deepEqual(before[1], { id: clipId, name: 'Second', start: originalStart, end: unchangedEnd, sourceOffset: 0 });
			const trim = { kind: 'trim', clipId, start: keptStart, end: unchangedEnd } as const;
			await assert.rejects(peer.request({ ...trim, revision: 2, end: unchangedEnd + 1 }), /Trim must keep a nonempty portion/u);
			assert.deepEqual(await readClipPages(peer, trackId, 2), before);
			const edited = await peer.request({ ...trim, revision: 2 });
			const trimmed = { id: clipId, name: 'Second', start: keptStart, end: unchangedEnd, sourceOffset };
			assert.deepEqual(edited.trimmedClip, { clip: trimmed, index: 1 });
			assert.deepEqual(await peer.request({ ...trim, revision: 3 }), { revision: 3, itemId: null });
			expected = await readClipPages(peer, trackId, 3);
			assert.deepEqual(expected, [before[0], trimmed]);
			await peer.request({ kind: 'undo', revision: 3 });
			assert.deepEqual(await readClipPages(peer, trackId, 4), before);
			await peer.request({ kind: 'redo', revision: 4 });
			assert.deepEqual(await readClipPages(peer, trackId, 5), expected);
			await peer.request({ kind: 'save', revision: 5 });
		} finally { await peer.close(); }
		const reopened = launchTracktionPeer({ ...launch, mode: 'open' });
		try {
			assert.deepEqual(await readClipPages(reopened, trackId, 0), expected);
			await reopened.request({ kind: 'render', revision: 0, asset: mixAsset });
			const pcm = waveData(await readFile(join(output, `${mixAsset}.wav`)));
			assert.deepEqual(pcm, Buffer.concat([waveData(lead), Buffer.alloc(sourceOffset * 4), waveData(source).subarray(sourceOffset * 4)]));
		} finally { await reopened.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('Tracktion range deletion at the displayed clip end keeps exact PCM in every mode', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-range-edge-'));
	const exchangeDirectory = join(root, 'exchange');
	const input = join(exchangeDirectory, 'input');
	const output = join(exchangeDirectory, 'output');
	const launch = { executable, exchangeDirectory, projectDirectory: join(root, 'project'), stateDirectory: join(root, 'settings') };
	const leadAsset = 'a'.repeat(32);
	const markerAsset = 'b'.repeat(32);
	const lead = wavFixture(210);
	const source = wavFixture(2_048);
	const marker = wavFixture();
	for (let frame = 0; frame < 2_048; ++frame) {
		source.writeInt16LE(frame * 7 - 3_000, 44 + frame * 4);
		source.writeInt16LE(2_000 - frame * 5, 46 + frame * 4);
	}
	const start = 500;
	const end = 2_258;
	try {
		await mkdir(input, { recursive: true });
		await mkdir(output);
		await writeFile(join(input, `${leadAsset}.wav`), lead);
		await writeFile(join(input, `${asset}.wav`), source);
		await writeFile(join(input, `${markerAsset}.wav`), marker);
		const peer = launchTracktionPeer({ ...launch, mode: 'create', sampleRate: 48_000 });
		let trackId: string;
		let otherId: string;
		let finalClips: TracktionClipPage['clips'] | undefined;
		let finalMix: Buffer | undefined;
		const render = async (active: typeof peer, revision: number, outputAsset: string) => {
			await active.request({ kind: 'render', revision, asset: outputAsset });
			return waveData(await readFile(join(output, `${outputAsset}.wav`)));
		};
		try {
			const [track] = (await peer.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			trackId = track.id;
			const { itemId } = await peer.request({ kind: 'addTrack', revision: 0, name: 'Other lane' });
			assert.ok(itemId);
			otherId = itemId;
			await peer.request({ kind: 'importFile', revision: 1, trackId, asset: leadAsset, name: 'Lead', start: 0 });
			await peer.request({ kind: 'importFile', revision: 2, trackId, asset, name: 'Audio', start: 210 });
			await peer.request({ kind: 'importFile', revision: 3, trackId, asset: markerAsset, name: 'Later', start: 2_560 });
			await peer.request({ kind: 'importFile', revision: 4, trackId: otherId, asset: markerAsset, name: 'Other', start: 3_072 });
			const original = await readClipPages(peer, trackId, 5);
			const other = await readClipPages(peer, otherId, 5);
			assert.deepEqual(original.map(({ start: from, end: to }) => [from, to]), [[0, 210], [210, end], [2_560, 2_624]]);
			const adjacent = { kind: 'deleteRange', mode: 'leaveGap', trackId, start, end: end - 1 } as const;
			await peer.request({ ...adjacent, revision: 5 });
			const survivingSample = (await readClipPages(peer, trackId, 6)).find(({ start: from }) => from === end - 1);
			assert.ok(survivingSample);
			assert.equal(survivingSample.end, end);
			assert.equal(survivingSample.sourceOffset, 2_047);
			let { revision } = await peer.request({ kind: 'undo', revision: 6 });
			for (const [index, mode] of (['leaveGap', 'perClip', 'track', 'allTracks'] as const).entries()) {
				const scope = mode === 'allTracks' ? { mode, trackId: null } as const : { mode, trackId } as const;
				({ revision } = await peer.request({ kind: 'deleteRange', ...scope, revision, start, end }));
				const later = mode === 'track' || mode === 'allTracks' ? 802 : 2_560;
				const otherStart = mode === 'allTracks' ? 1_314 : 3_072;
				finalClips = await readClipPages(peer, trackId, revision);
				assert.deepEqual(finalClips.map(({ start: from, end: to, sourceOffset }) => [from, to, sourceOffset]),
					[[0, 210, 0], [210, start, 0], [later, later + 64, 0]], mode);
				assert.deepEqual((await readClipPages(peer, otherId, revision)).map(({ start: from, end: to }) => [from, to]), [[otherStart, otherStart + 64]], mode);
				finalMix = Buffer.alloc((otherStart + 64) * 4);
				waveData(lead).copy(finalMix);
				waveData(source).subarray(0, (start - 210) * 4).copy(finalMix, 210 * 4);
				waveData(marker).copy(finalMix, later * 4);
				waveData(marker).copy(finalMix, otherStart * 4);
				assert.deepEqual(await render(peer, revision, `${index + 1}`.repeat(32)), finalMix, mode);
				({ revision } = await peer.request({ kind: 'undo', revision }));
				assert.deepEqual(await readClipPages(peer, trackId, revision), original, mode);
				assert.deepEqual(await readClipPages(peer, otherId, revision), other, mode);
				({ revision } = await peer.request({ kind: 'redo', revision }));
				assert.deepEqual(await readClipPages(peer, trackId, revision), finalClips, mode);
				if (mode !== 'allTracks') ({ revision } = await peer.request({ kind: 'undo', revision }));
			}
			await peer.request({ kind: 'save', revision });
		} finally { await peer.close(); }
		const reopened = launchTracktionPeer({ ...launch, mode: 'open' });
		try {
			assert.ok(finalClips && finalMix);
			assert.deepEqual(await readClipPages(reopened, trackId, 0), finalClips);
			assert.deepEqual(await render(reopened, 0, 'e'.repeat(32)), finalMix);
		} finally { await reopened.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('Tracktion range deletion at a split clip’s displayed start discards the selected head', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-range-start-'));
	const exchangeDirectory = join(root, 'exchange');
	try {
		await mkdir(join(exchangeDirectory, 'input'), { recursive: true });
		await writeFile(join(exchangeDirectory, 'input', `${asset}.wav`), wavFixture(2_048));
		const peer = launchTracktionPeer({ executable, exchangeDirectory, projectDirectory: join(root, 'project'),
			stateDirectory: join(root, 'settings'), mode: 'create', sampleRate: 48_000 });
		try {
			const [track] = (await peer.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			const trackId = track.id;
			const { itemId: clipId } = await peer.request({ kind: 'importFile', revision: 0, trackId, asset, name: 'Audio', start: 100 });
			assert.ok(clipId);
			await peer.request({ kind: 'split', revision: 1, clipId, frame: 289 });
			const before = await readClipPages(peer, trackId, 2);
			assert.deepEqual(before.map(({ start, end, sourceOffset }) => [start, end, sourceOffset]), [[100, 289, 0], [289, 2_148, 189]]);
			await peer.request({ kind: 'deleteRange', revision: 2, mode: 'leaveGap', trackId, start: 289, end: 500 });
			assert.deepEqual((await readClipPages(peer, trackId, 3)).map(({ start, end, sourceOffset }) => [start, end, sourceOffset]),
				[[100, 289, 0], [500, 2_148, 400]]);
			await peer.request({ kind: 'undo', revision: 3 });
			assert.deepEqual(await readClipPages(peer, trackId, 4), before);
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('a full Tracktion Edit survives a refused Add Track with its audio and history', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-track-limit-'));
	const exchangeDirectory = join(root, 'exchange');
	const launch = { executable, exchangeDirectory, projectDirectory: join(root, 'project'), stateDirectory: join(root, 'settings') };
	const source = wavFixture();
	const output = 'f'.repeat(32);
	try {
		await mkdir(join(exchangeDirectory, 'input'), { recursive: true });
		await mkdir(join(exchangeDirectory, 'output'));
		await writeFile(join(exchangeDirectory, 'input', `${asset}.wav`), source);
		const peer = launchTracktionPeer({ ...launch, mode: 'create', sampleRate: 48_000 });
		let expected: TracktionProjectPage['tracks'];
		try {
			const [track] = (await peer.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			await peer.request({ kind: 'save', revision: 0 });
			const imported = await peer.request({ kind: 'import', trackId: track.id, revision: 0, asset,
				name: 'Unsaved audio', start: 37, sourceOffset: 5, frames: 52 });
			let revision = imported.revision;
			// The pinned Tracktion limit of 400 includes five internal tracks.
			for (let index = 1; index <= 394; index += 1) {
				({ revision } = await peer.request({ kind: 'addTrack', revision, name: `Unsaved ${index}` }));
			}
			({ revision } = await peer.request({ kind: 'setTrackMix', revision, trackId: track.id,
				gainDb: 0, pan: 0, muted: true, solo: false }));
			({ revision } = await peer.request({ kind: 'undo', revision }));
			const before = await readTrackPages(peer);
			assert.ok(before[0]?.canUndo && before[0].canRedo);
			expected = before.flatMap((page) => page.tracks);
			assert.equal(expected.length, 395);

			await assert.rejects(peer.request({ kind: 'addTrack', revision, name: 'Beyond the limit' }), /Tracktion (?:refused|session)/u);
			assert.deepEqual(await readTrackPages(peer), before);
			({ revision } = await peer.request({ kind: 'redo', revision }));
			assert.equal((await peer.request({ kind: 'trackMix', revision, trackId: track.id })).muted, true);
			({ revision } = await peer.request({ kind: 'undo', revision }));
			await peer.request({ kind: 'save', revision });
		} finally { await peer.close(); }

		const reopened = launchTracktionPeer({ ...launch, mode: 'open' });
		try {
			assert.deepEqual((await readTrackPages(reopened)).flatMap((page) => page.tracks), expected);
			await reopened.request({ kind: 'render', revision: 0, asset: output });
			const pcm = waveData(await readFile(join(exchangeDirectory, 'output', `${output}.wav`)));
			assert.deepEqual(pcm, Buffer.concat([Buffer.alloc(37 * 4), waveData(source).subarray(5 * 4, 57 * 4)]));
		} finally { await reopened.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

async function readTrackPages(peer: ReturnType<typeof launchTracktionPeer>): Promise<TracktionProjectPage[]> {
	const pages: TracktionProjectPage[] = [];
	for (let offset: number | null = 0; offset !== null;) {
		const page: TracktionProjectPage = await peer.request({ kind: 'project', offset });
		pages.push(page);
		offset = page.nextOffset;
	}
	return pages;
}

test('Tracktion fits 64 tracks with fully escaped names in one reply', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-track-pages-'));
	try {
		const exchangeDirectory = join(root, 'exchange');
		await mkdir(exchangeDirectory);
		const peer = launchTracktionPeer({ executable, mode: 'create', sampleRate: 48_000, exchangeDirectory,
			projectDirectory: join(root, 'project'), stateDirectory: join(root, 'settings') });
		try {
			const tracks = [];
			for (let revision = 0; revision < 65; revision += 1) {
				const name = '\u0001'.repeat(61) + String(revision).padStart(3, '0');
				const { itemId } = await peer.request({ kind: 'addTrack', revision, name });
				assert.ok(itemId);
				tracks.push({ id: itemId, name, clipCount: 0 });
			}
			const first = await peer.request({ kind: 'project', offset: 1 });
			assert.equal(first.revision, 65);
			assert.equal(first.tracks.length, 64);
			assert.deepEqual(first.tracks, tracks.slice(0, 64));
			assert.equal(first.nextOffset, 65);
			const last = await peer.request({ kind: 'project', offset: 65 });
			assert.equal(last.revision, first.revision);
			assert.deepEqual(last.tracks, tracks.slice(64));
			assert.equal(last.nextOffset, null);
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('Tracktion fills the frame with clip rows while keeping fully escaped names intact', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-page-'));
	const exchangeDirectory = join(root, 'exchange');
	try {
		await mkdir(join(exchangeDirectory, 'input'), { recursive: true });
		await writeFile(join(exchangeDirectory, 'input', `${asset}.wav`), wavFixture());
		const peer = launchTracktionPeer({ executable, mode: 'create', sampleRate: 48_000, exchangeDirectory,
			projectDirectory: join(root, 'project'), stateDirectory: join(root, 'settings') });
		try {
			const [track] = (await peer.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			const trackId = track.id;
			const name = '\u0001'.repeat(128);
			const { itemId: clipId } = await peer.request({ kind: 'import', revision: 0, trackId, asset,
				name, start: 0, sourceOffset: 5, frames: 52 });
			assert.ok(clipId);
			const clipIds = [clipId];
			for (let index = 1; index < 150; index += 1) {
				const duplicate: TracktionEditResult = await peer.request({ kind: 'duplicateClip', revision: index, trackId, clipId, start: index * 64 });
				assert.ok(duplicate.itemId);
				clipIds.push(duplicate.itemId);
			}
			const revision = 150;
			const summary = await peer.request({ kind: 'project', offset: 0 });
			assert.deepEqual(summary.tracks, [{ ...track, clipCount: revision }]);
			const clipPage = { kind: 'clips', revision, trackId } as const;
			const first = await peer.request({ ...clipPage, offset: 0 });
			assert.equal(first.revision, revision);
			assert.ok(first.clips.length > 64 && first.clips.length < revision);
			assert.equal(first.nextOffset, first.clips.length);
			assert.deepEqual(await readClipPages(peer, trackId, revision), clipIds.map((id, index) => ({
				id, name, start: index * 64, end: index * 64 + 52, sourceOffset: 5,
			})));
			assert.deepEqual(await peer.request({ ...clipPage, offset: revision }), { revision, clips: [], nextOffset: null });
			await assert.rejects(peer.request({ ...clipPage, offset: revision + 1 }), /clip page/u);
			await assert.rejects(peer.request({ ...clipPage, trackId: '18446744073709551615', offset: 0 }), /clip page/u);
			await assert.rejects(peer.request({ ...clipPage, revision: revision - 1, offset: 64 }), /revision/u);
			assert.deepEqual((await peer.request({ kind: 'project', offset: 1 })).tracks, []);
			await assert.rejects(peer.request({ kind: 'project', offset: 2 }), /track page/u);
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('a variable clip page must advance by its returned rows and stay within the row limit', () => {
	const command = { kind: 'clips', revision: 7, trackId: '12', offset: 64 } as const;
	const clip = { id: '20', name: 'Voice', start: 0, end: 32, sourceOffset: 0 };
	const reply = { revision: 7, clips: [clip], nextOffset: 65 };
	const read = (value: unknown) => inspectTracktionReply({ ok: true, value }, command);
	assert.deepEqual(read(reply), reply);
	assert.throws(() => read({ ...reply, nextOffset: 66 }), /page cursor/u);
	assert.throws(() => read({ ...reply, clips: [], nextOffset: 64 }), /page cursor/u);
	assert.throws(() => read({ ...reply, clips: Array.from({ length: 257 }, () => clip), nextOffset: null }), /Tracktion clips/u);
});

test('Tracktion clip edits follow track moves and history without accepting a removed clip ID', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-clip-ownership-'));
	const exchangeDirectory = join(root, 'exchange');
	try {
		const input = join(exchangeDirectory, 'input');
		await mkdir(input, { recursive: true });
		await writeFile(join(input, asset + '.wav'), wavFixture(64));
		const peer = launchTracktionPeer({ executable, mode: 'create', sampleRate: 48_000, exchangeDirectory,
			projectDirectory: join(root, 'project'), stateDirectory: join(root, 'settings') });
		try {
			const { tracks: [source] } = await peer.request({ kind: 'project', offset: 0 });
			assert.ok(source);
			const added = await peer.request({ kind: 'addTrack', name: 'Destination', revision: 0 });
			const destination = added.itemId;
			assert.ok(destination);
			const imported = await peer.request({ kind: 'importFile', revision: added.revision, trackId: source.id, asset, name: 'Tone', start: 0 });
			const clipId = imported.itemId;
			assert.ok(clipId);
			const moved = await peer.request({ kind: 'moveClip', revision: imported.revision, clipId, trackId: destination, start: 128 });
			const page = { kind: 'clips', trackId: destination, offset: 0 } as const;
			const trim = { kind: 'trim', clipId, start: 132, end: 192 } as const;
			const trimmed = await peer.request({ ...trim, revision: moved.revision });
			assert.equal((await peer.request({ ...page, revision: trimmed.revision })).clips[0]?.start, 132);
			assert.deepEqual((await peer.request({ ...page, trackId: source.id, revision: trimmed.revision })).clips, []);
			const removed = await peer.request({ kind: 'deleteRange', mode: 'leaveGap', trackId: destination,
				revision: trimmed.revision, start: 132, end: 192 });
			await assert.rejects(peer.request({ ...trim, revision: removed.revision }), /Unknown Tracktion clip/u);
			const undone = await peer.request({ kind: 'undo', revision: removed.revision });
			const restored = await peer.request({ ...trim, start: 138, revision: undone.revision });
			assert.deepEqual((await peer.request({ ...page, revision: restored.revision })).clips.map(({ id, start }) => [id, start]),
				[[clipId, 138]]);
			const duplicated = await peer.request({ kind: 'duplicateTrack', trackId: destination, revision: restored.revision });
			const duplicatedTrack = duplicated.itemId;
			assert.ok(duplicatedTrack);
			const [duplicate] = (await peer.request({ ...page, trackId: duplicatedTrack, revision: duplicated.revision })).clips;
			assert.ok(duplicate);
			const trackUndone = await peer.request({ kind: 'undo', revision: duplicated.revision });
			await assert.rejects(peer.request({ ...trim, clipId: duplicate.id, start: 140, revision: trackUndone.revision }),
				/Unknown Tracktion clip/u);
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('Tracktion clip pages and mixer reject a detached track and accept it again after Redo', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-track-lookup-'));
	const peer = launchTracktionPeer({ executable, mode: 'create', sampleRate: 48_000, exchangeDirectory: root,
		projectDirectory: join(root, 'project'), stateDirectory: join(root, 'state') });
	try {
		const { itemId: trackId } = await peer.request({ kind: 'addTrack', revision: 0, name: 'Track lookup' });
		assert.ok(trackId);
		const before = await peer.request({ kind: 'trackMix', revision: 1, trackId });
		assert.deepEqual((await peer.request({ kind: 'clips', revision: 1, trackId, offset: 0 })).clips, []);
		const { revision: undone } = await peer.request({ kind: 'undo', revision: 1 });
		await assert.rejects(peer.request({ kind: 'trackMix', revision: undone, trackId }), /Unknown Tracktion audio track/u);
		await assert.rejects(peer.request({ kind: 'clips', revision: undone, trackId, offset: 0 }), /does not belong to this project/u);
		const { revision: redone } = await peer.request({ kind: 'redo', revision: undone });
		assert.deepEqual(await peer.request({ kind: 'trackMix', revision: redone, trackId }), before);
		assert.deepEqual((await peer.request({ kind: 'clips', revision: redone, trackId, offset: 0 })).clips, []);
	} finally {
		try { await peer.close(); }
		finally { await rm(root, { recursive: true, force: true }); }
	}
});
