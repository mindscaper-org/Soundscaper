/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { TracktionRejectedCommand } from '../../../desktop/tracktion-peer-contract.ts';
import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { readTracktionProjectRequest } from '../../../desktop/tracktion-project-request.ts';
import { TracktionProjectService } from '../../../desktop/tracktion-project-service.ts';
import { exerciseInterruptedExport } from './export_peer_fixture.ts';
import { writeFileSizeLimitedPeer } from './file-size-limited-peer-fixture.ts';
import { waveData, wavFixture } from './wave_fixture.ts';
import './delete_fade_peer_test.ts';
import './float_render_peer_test.ts';
import './fader_automation_peer_test.ts';
import './split_fade_peer_test.ts';
import './split_stretch_peer_test.ts';
import './trim_fade_peer_test.ts';

const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
if (!executable) throw new Error('Run the Tracktion render test through CTest.');

test('a short Tracktion WAV write preserves the destination and the live Edit', { skip: process.platform !== 'linux' }, async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-short-render-'));
	const limited = join(root, 'limited-peer');
	const project = join(root, 'project');
	const source = join(root, 'source.wav');
	const output = join(root, 'mix.wav');
	const originalAudio = wavFixture(200_000);
	const owner = {};
	let exchange: string | undefined;
	const service = new TracktionProjectService({
		scratchRoot: join(root, 'scratch'), isOwnerCurrent: (caller) => caller === owner,
		chooseCreateDirectory: async () => project, chooseOpenProject: async () => null,
		chooseWave: async () => source, chooseExport: async () => output,
		startPeer: async (options) => {
			exchange = options.exchangeDirectory;
			return launchTracktionPeer({ ...options, executable: limited });
		},
	});
	try {
		await mkdir(project);
		await writeFileSizeLimitedPeer(limited);
		await writeFile(source, originalAudio);
		const opened = await service.request(owner, { kind: 'create', sampleRate: 48_000 });
		assert.ok(opened && 'sessionId' in opened && exchange);
		const { sessionId } = opened;
		const [track] = opened.project.tracks;
		assert.ok(track);
		const imported = await service.request(owner, { kind: 'import', sessionId, trackId: track.id, revision: 0, start: 0 });
		assert.ok(imported && 'itemId' in imported && imported.itemId);
		const added = await service.request(owner, { kind: 'duplicateClip', sessionId, revision: imported.revision,
			trackId: track.id, clipId: imported.itemId, start: 200_000 });
		assert.ok(added && 'itemId' in added && added.itemId);
		const witness = await service.request(owner, { kind: 'addTrack', sessionId, revision: added.revision, name: 'Redo witness' });
		assert.ok(witness && 'itemId' in witness);
		const undone = await service.request(owner, { kind: 'undo', sessionId, revision: witness.revision });
		assert.ok(undone && 'itemId' in undone);
		const page = { kind: 'project', sessionId, offset: 0 } as const;
		const before = await service.request(owner, page);
		assert.ok(before && 'tracks' in before && before.canUndo && before.canRedo);
		const full = { kind: 'render', sessionId, revision: before.revision } as const;
		await service.request(owner, { ...full, start: 0, end: 10_000 });
		const previous = await readFile(output);
		const previousPcm = waveData(previous);
		assert.deepEqual(previousPcm, waveData(originalAudio).subarray(0, 10_000 * 4));
		const headerBytes = previous.length - previousPcm.length;
		const firstUnwritableFrame = Math.floor((1024 * 1024 - headerBytes) / 4) + 1;

		for (const request of [full, { ...full, start: 0, end: firstUnwritableFrame }]) {
			let refusal: unknown;
			await service.request(owner, request).catch((error: unknown) => { refusal = error; });
			const attempted = await readFile(output);
			assert.equal(attempted.length, previous.length, 'A short render must preserve the previous export.');
			assert.deepEqual(attempted, previous);
			assert.ok(refusal instanceof TracktionRejectedCommand);
			assert.match(refusal.message, /complete WAV export/u);
			assert.deepEqual(await readdir(join(exchange, 'output')), []);
			assert.deepEqual(await service.request(owner, page), before);
		}

		const redone = await service.request(owner, { kind: 'redo', sessionId, revision: before.revision });
		assert.ok(redone && 'itemId' in redone);
		const after = await service.request(owner, page);
		assert.ok(after && 'tracks' in after);
		assert.equal(after.tracks[1]?.name, 'Redo witness');
		const removed = await service.request(owner, { kind: 'deleteClip', sessionId, revision: after.revision, clipId: added.itemId });
		assert.ok(removed && 'itemId' in removed);
		await service.request(owner, { ...full, revision: removed.revision });
		assert.deepEqual(waveData(await readFile(output)), waveData(originalAudio));
		assert.deepEqual(await readdir(join(exchange, 'output')), []);
	} finally {
		try { await service.dispose(); }
		finally { await rm(root, { recursive: true, force: true }); }
	}
});

for (const unavailable of ['project media', 'export staging'] as const) {
	test(`desktop Tracktion WAV export refuses unavailable ${unavailable} and retries with exact PCM`, async () => {
		const { reference, retried, source } = await exerciseInterruptedExport(executable, 'render', unavailable);
		const pcm = waveData(retried);
		assert.deepEqual(pcm, waveData(reference));
		assert.deepEqual(pcm.subarray(0, 64 * 4), Buffer.alloc(64 * 4));
		assert.deepEqual(pcm.subarray(64 * 4), waveData(source));
	});
}

test('Tracktion exports a persisted reversed wave from a cold detached Edit', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-reversed-render-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const edit = join(projectDirectory, 'project.tracktionedit');
	const input = join(exchangeDirectory, 'input');
	const output = join(exchangeDirectory, 'output');
	const launch = { executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'settings') };
	const asset = '1'.repeat(32);
	const frames = 4800;
	const start = 5760;
	const wave = wavFixture(frames);
	for (let frame = 0; frame < frames; frame += 1) {
		wave.writeInt16LE(4096 + frame, 44 + frame * 4);
		wave.writeInt16LE(-2048 - frame, 46 + frame * 4);
	}
	try {
		await Promise.all([mkdir(input, { recursive: true }), mkdir(output, { recursive: true })]);
		await writeFile(join(input, `${asset}.wav`), wave);
		const created = launchTracktionPeer({ ...launch, mode: 'create', sampleRate: 48_000 });
		try {
			const [track] = (await created.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			const clip = await created.request({ kind: 'importFile', revision: 0, trackId: track.id, asset, name: 'Source', start: 0 });
			assert.ok(clip.itemId);
			await created.request({ kind: 'duplicateClip', revision: 1, trackId: track.id, clipId: clip.itemId, start });
			await created.request({ kind: 'save', revision: 2 });
		} finally { await created.close(); }
		let waves = 0;
		const authored = (await readFile(edit, 'utf8')).replace(/<AUDIOCLIP\b/gu, (tag) => ++waves === 2 ? `${tag} isReversed="1"` : tag);
		assert.equal(waves, 2);
		await writeFile(edit, authored);
		const forward = waveData(wave);
		const reversed = Buffer.alloc(forward.length);
		for (let frame = 0; frame < frames; frame += 1)
			forward.copy(reversed, frame * 4, (frames - 1 - frame) * 4, (frames - frame) * 4);

		const peer = launchTracktionPeer({ ...launch, mode: 'open' });
		try {
			const project = { kind: 'project', offset: 0 } as const;
			const before = await peer.request(project);
			assert.equal(before.tracks[0]?.clipCount, 2);
			const render = { kind: 'render', revision: 0 } as const;
			const whole = '2'.repeat(32);
			await peer.request({ ...render, asset: whole });
			const pcm = waveData(await readFile(join(output, `${whole}.wav`)));
			assert.equal(pcm.length, (start + frames) * 4);
			assert.ok(pcm.subarray(0, start * 4).equals(Buffer.concat([forward, Buffer.alloc((start - frames) * 4)])));
			assert.ok(pcm.subarray(start * 4).equals(reversed), 'The reversed clip must retain its reversed stereo PCM.');

			const slice = '3'.repeat(32);
			await peer.request({ ...render, asset: slice, start: start + 64, end: start + 257 });
			assert.ok(waveData(await readFile(join(output, `${slice}.wav`))).equals(reversed.subarray(64 * 4, 257 * 4)));
			assert.deepEqual(await peer.request(project), before);
		} finally { await peer.close(); }

		if (process.platform === 'linux') {
			const limited = join(root, 'limited-peer');
			await writeFileSizeLimitedPeer(limited, 2);
			const constrained = launchTracktionPeer({ ...launch, executable: limited, mode: 'open' });
			try {
				const project = { kind: 'project', offset: 0 } as const;
				const before = await constrained.request(project);
				const files = (await readdir(output)).sort();
				await assert.rejects(constrained.request({
					kind: 'render', revision: 0, asset: '4'.repeat(32), start, end: start + 64,
				}), /could not render a reversed clip source/u);
				assert.deepEqual((await readdir(output)).sort(), files);
				assert.deepEqual(await constrained.request(project), before);
			} finally { await constrained.close(); }
		}
		const media = join(projectDirectory, 'media');
		const owned = await readdir(media);
		assert.equal(owned.length, 1);
		assert.ok(owned[0] && (await readFile(join(media, owned[0]))).equals(wave));
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('Tracktion WAV export applies automatic crossfades from a cold or reopened Edit', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-render-crossfade-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const edit = join(projectDirectory, 'project.tracktionedit');
	const input = join(exchangeDirectory, 'input');
	const output = join(exchangeDirectory, 'output');
	const launch = { executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state') };
	const asset = '1'.repeat(32);
	const wave = wavFixture(9600);
	try {
		await Promise.all([mkdir(input, { recursive: true }), mkdir(output, { recursive: true })]);
		await writeFile(join(input, `${asset}.wav`), wave);
		const created = launchTracktionPeer({ ...launch, mode: 'create', sampleRate: 48_000 });
		try {
			const [track] = (await created.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			await created.request({ kind: 'importFile', revision: 0, trackId: track.id, asset, name: 'Left clip', start: 0 });
			await created.request({ kind: 'importFile', revision: 1, trackId: track.id, asset, name: 'Right clip', start: 4800 });
			await created.request({ kind: 'save', revision: 2 });
		} finally { await created.close(); }

		const original = await readFile(edit, 'utf8');
		const cases = [
			{ name: 'paired', left: 'autoCrossfade="1"', right: 'autoCrossfade="1"', levels: [4096, 4096, 4096] },
			{ name: 'left only', left: 'autoCrossfade="1" fadeOut="0.075"', right: '', levels: [7168, 6144, 5120] },
			{ name: 'plain', left: '', right: '', levels: [8192, 8192, 8192] },
		];
		const render = async (peer: ReturnType<typeof launchTracktionPeer>, id: string) => {
			await peer.request({ kind: 'render', revision: 0, asset: id });
			return waveData(await readFile(join(output, `${id}.wav`)));
		};
		const source = waveData(wave);
		for (const [index, fixture] of cases.entries()) {
			let matches = 0;
			const authored = original.replace(/(<AUDIOCLIP\b[^>]*\bname="(Left|Right) clip"[^>]*)(>)/gu, (_tag, prefix: string, side: string) => {
				matches += 1;
				return `${prefix} ${side === 'Left' ? fixture.left : fixture.right}>`;
			});
			assert.equal(matches, 2);
			await writeFile(edit, authored);
			const peer = launchTracktionPeer({ ...launch, mode: 'open' });
			let first: Buffer;
			try {
				first = await render(peer, String(index + 2).repeat(32));
				assert.equal(first.length, 14400 * 4);
				assert.ok(first.subarray(0, 4800 * 4).equals(source.subarray(0, 4800 * 4)));
				assert.ok(first.subarray(9600 * 4).equals(source.subarray(4800 * 4)));
				const overlap = [6000, 7200, 8400].map(frame => [first.readInt16LE(frame * 4), first.readInt16LE(frame * 4 + 2)]);
				assert.deepEqual(overlap, fixture.levels.map(level => [level, -level / 2]), fixture.name);
				await peer.request({ kind: 'save', revision: 0 });
			} finally { await peer.close(); }
			const reopened = launchTracktionPeer({ ...launch, mode: 'open' });
			try {
				const second = await render(reopened, String(index + 5).repeat(32));
				assert.ok(second.equals(first), `${fixture.name} crossfade PCM must survive Save and Open`);
			} finally { await reopened.close(); }
		}
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('Tracktion exports the authored Warp Time positions of an owned WAV', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-render-warp-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const edit = join(projectDirectory, 'project.tracktionedit');
	const input = join(exchangeDirectory, 'input');
	const output = join(exchangeDirectory, 'output');
	const launch = { executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state') };
	const asset = '1'.repeat(32);
	const wave = wavFixture(96000);
	wave.fill(0, 44);
	for (const [from, until] of [[2400, 7200], [14400, 24000], [33600, 38400], [78000, 84000]]) {
		for (let frame = from; frame < until; frame += 1) {
			const envelope = Math.min(1, (frame - from) / 96, (until - frame) / 96);
			const sample = Math.round(8192 * envelope * Math.sin((frame - from) * Math.PI / 24));
			wave.writeInt16LE(sample, 44 + frame * 4);
			wave.writeInt16LE(Math.round(-sample / 2), 46 + frame * 4);
		}
	}
	try {
		await Promise.all([mkdir(input, { recursive: true }), mkdir(output, { recursive: true })]);
		await writeFile(join(input, `${asset}.wav`), wave);
		const created = launchTracktionPeer({ ...launch, mode: 'create', sampleRate: 48_000 });
		try {
			const [track] = (await created.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			await created.request({ kind: 'importFile', revision: 0, trackId: track.id, asset, name: 'Warp clip', start: 0 });
			await created.request({ kind: 'save', revision: 1 });
		} finally { await created.close(); }
		const original = await readFile(edit, 'utf8');
		const markers = [[0, 0], [0.25, 0.25], [0.5, 0.7], [1.5, 1.5], [2, 2]]
			.map(([source, warp]) => `<WARPMARKER sourceTime="${source}" warpTime="${warp}"/>`).join('');
		const warp = `<WARPTIME warpEndMarkerTime="2"><WARPMARKERS>${markers}</WARPMARKERS></WARPTIME>`;
		const authored = original.replace(/(<AUDIOCLIP\b[^>]*>)([\s\S]*?)<\/AUDIOCLIP>/u,
			(_tag, prefix: string, children: string) => `${prefix.slice(0, -1)} warpTime="1">${children}${warp}</AUDIOCLIP>`);
		assert.notEqual(authored, original);
		await writeFile(edit, authored);
		const render = async (id: string) => {
			const peer = launchTracktionPeer({ ...launch, mode: 'open' });
			try {
				await peer.request({ kind: 'render', revision: 0, asset: id });
				await peer.request({ kind: 'save', revision: 0 });
				return waveData(await readFile(join(output, `${id}.wav`)));
			} finally { await peer.close(); }
		};
		const pcm = await render('2'.repeat(32));
		assert.equal(pcm.length, 96000 * 4);
		const peak = (start: number, end: number, channel = 0) => {
			let maximum = 0;
			for (let frame = start; frame < end; frame += 1)
				maximum = Math.max(maximum, Math.abs(pcm.readInt16LE(frame * 4 + channel * 2)));
			return maximum;
		};
		assert.ok(peak(29000, 31000) > 2048, 'Warp Time must extend the second pulse past its original end');
		assert.ok(peak(29000, 31000, 1) > 1024);
		assert.ok(peak(14300, 15100) < 2048, 'The second pulse must move beyond its original start');
		assert.ok(peak(2800, 5600) > 4096, 'The identity segment must keep its first pulse at the authored time');
		assert.ok(peak(7400, 8000) < 2048, 'The identity segment must end its first pulse without stretcher delay');
		assert.ok((await render('3'.repeat(32))).equals(pcm));
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('Tracktion cold WAV export renders a persisted pitch shift at the authored frame boundaries', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-render-pitch-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const edit = join(projectDirectory, 'project.tracktionedit');
	const input = join(exchangeDirectory, 'input');
	const output = join(exchangeDirectory, 'output');
	const launch = { executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state') };
	const sampleRate = 48_000;
	const start = 2_048;
	const asset = 'a'.repeat(32);
	const wave = wavFixture(sampleRate);
	for (let frame = 0; frame < sampleRate; ++frame) {
		const sample = Math.round(8_192 * Math.sin(frame * Math.PI / 24));
		wave.writeInt16LE(sample, 44 + frame * 4);
		wave.writeInt16LE(-sample, 46 + frame * 4);
	}
	const render = async (peer: ReturnType<typeof launchTracktionPeer>, revision: number, id: string) => {
		const destination = join(output, `${id}.wav`);
		let timer: ReturnType<typeof setTimeout> | undefined;
		const deadline = new Promise<never>((_resolve, reject) => {
			timer = setTimeout(() => reject(new Error('A one-second Tracktion clip stalled during WAV export')), 6_000);
		});
		try {
			await Promise.race([peer.request({ kind: 'render', revision, asset: id }), deadline]);
			return waveData(await readFile(destination));
		} finally { clearTimeout(timer); }
	};
	try {
		await Promise.all([mkdir(input, { recursive: true }), mkdir(output, { recursive: true })]);
		await writeFile(join(input, `${asset}.wav`), wave);
		const created = launchTracktionPeer({ ...launch, mode: 'create', sampleRate });
		try {
			const [track] = (await created.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			await created.request({ kind: 'importFile', revision: 0, trackId: track.id, asset, name: 'Pitch witness', start });
			await created.request({ kind: 'save', revision: 1 });
			assert.deepEqual(await render(created, 1, 'b'.repeat(32)), Buffer.concat([Buffer.alloc(start * 4), waveData(wave)]));
		} finally { await created.close(); }
		const original = await readFile(edit, 'utf8');
		const authored = original.replace(/<AUDIOCLIP\b[^>]*>/u, tag =>
			`${tag.replace(/\s+(?:pitchChange|elastiqueMode)="[^"]*"/gu, '').slice(0, -1)} pitchChange="12.0" elastiqueMode="15">`);
		assert.notEqual(authored, original);
		await writeFile(edit, authored);
		const cold = launchTracktionPeer({ ...launch, mode: 'open' });
		let pitched: Buffer;
		try {
			pitched = await render(cold, 0, 'c'.repeat(32));
			assert.equal(pitched.length, (start + sampleRate) * 4);
			assert.deepEqual(pitched.subarray(0, start * 4), Buffer.alloc(start * 4));
			const magnitude = (frequency: number, channel: number, from: number) => {
				let sine = 0;
				let cosine = 0;
				for (let frame = 0; frame < 4_800; ++frame) {
					const sample = pitched.readInt16LE((start + from + frame) * 4 + channel * 2);
					const phase = 2 * Math.PI * frequency * frame / sampleRate;
					sine += Math.sin(phase) * sample;
					cosine += Math.cos(phase) * sample;
				}
				return Math.hypot(sine, cosine) / 2_400;
			};
			for (const from of [0, 12_000, 43_200]) {
				for (const channel of [0, 1]) {
					assert.ok(magnitude(2_000, channel, from) > 5_000, 'The octave-up signal must cover the authored clip.');
					assert.ok(magnitude(1_000, channel, from) < 500, 'The original pitch must not be mixed into the shifted clip.');
				}
			}
			assert.deepEqual(await render(cold, 0, 'd'.repeat(32)), pitched);
			const from = start + 9_001, until = start + 30_003, end = until + 307;
			const pcm = { kind: 'renderPcm', revision: 0, start: from, end } as const;
			await cold.request({ ...pcm, asset: 'f'.repeat(32) });
			await cold.request({ ...pcm, asset: '1'.repeat(32), clipInput: { end: until, isolateStart: true } });
			const before = waveData(await readFile(join(output, `${'f'.repeat(32)}.wav`)));
			const after = waveData(await readFile(join(output, `${'1'.repeat(32)}.wav`)));
			const keptBytes = (until - from) * 8;
			assert.ok(after.subarray(0, keptBytes).equals(before.subarray(0, keptBytes)), 'The crop must retain the original pitch-shifted samples.');
			assert.ok(after.subarray(keptBytes).equals(Buffer.alloc((end - until) * 8)));
			await cold.request({ kind: 'save', revision: 0 });
		} finally { await cold.close(); }
		const reopened = launchTracktionPeer({ ...launch, mode: 'open' });
		try { assert.deepEqual(await render(reopened, 0, 'e'.repeat(32)), pitched); }
		finally { await reopened.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('Tracktion cold WAV export applies a saved clip effect chain', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-render-clip-effects-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const edit = join(projectDirectory, 'project.tracktionedit');
	const input = join(exchangeDirectory, 'input');
	const output = join(exchangeDirectory, 'output');
	const launch = { executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state') };
	const asset = 'a'.repeat(32);
	const frames = 4_096;
	const source = wavFixture(frames);
	const originalPcm = waveData(source);
	const inverted = Buffer.alloc(originalPcm.length);
	for (let offset = 0; offset < originalPcm.length; offset += 2)
		inverted.writeInt16LE(-originalPcm.readInt16LE(offset), offset);
	try {
		await Promise.all([mkdir(input, { recursive: true }), mkdir(output, { recursive: true })]);
		await writeFile(join(input, `${asset}.wav`), source);
		const created = launchTracktionPeer({ ...launch, mode: 'create', sampleRate: 48_000 });
		try {
			const [track] = (await created.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			const { itemId: clipId } = await created.request({ kind: 'importFile', revision: 0, trackId: track.id, asset, name: 'Dry', start: 0 });
			assert.ok(clipId);
			await created.request({ kind: 'duplicateClip', revision: 1, trackId: track.id, clipId, start: frames });
			await created.request({ kind: 'duplicateClip', revision: 2, trackId: track.id, clipId, start: frames * 2 });
			await created.request({ kind: 'duplicateClip', revision: 3, trackId: track.id, clipId, start: frames * 3 });
			await created.request({ kind: 'save', revision: 4 });
		} finally { await created.close(); }
		const original = await readFile(edit, 'utf8');
		let clipIndex = 0;
		const authored = original.replace(/(<AUDIOCLIP\b[^>]*>)([\s\S]*?)<\/AUDIOCLIP>/gu,
			(clip, tag: string, children: string) => {
				const index = clipIndex++;
				if (index === 0) return clip;
				const effects = '<EFFECT type="invert"/>'.repeat(index === 2 ? 2 : 1);
				const wave = index === 3 ? `${tag.slice(0, -1)} isReversed="1">` : tag;
				return `${wave}${children}<EFFECTS>${effects}</EFFECTS></AUDIOCLIP>`;
			});
		assert.equal(clipIndex, 4);
		await writeFile(edit, authored);
		const expected = Buffer.concat([originalPcm, inverted, originalPcm, originalPcm]);
		for (const token of ['b', 'c']) {
			const peer = launchTracktionPeer({ ...launch, mode: 'open' });
			try {
				const before = await peer.request({ kind: 'project', offset: 0 });
				const mix = token.repeat(32);
				await peer.request({ kind: 'render', revision: 0, asset: mix });
				const actual = waveData(await readFile(join(output, `${mix}.wav`)));
				assert.deepEqual([0, 1, 2, 3].map(index => actual.readInt16LE(index * frames * 4)), [4_096, -4_096, 4_096, 4_096]);
				assert.deepEqual(actual, expected);
				assert.deepEqual(await peer.request({ kind: 'project', offset: 0 }), before);
				await peer.request({ kind: 'save', revision: 0 });
			} finally { await peer.close(); }
		}
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('Tracktion exports saved built-in Volume and Pan clip processing', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-render-clip-volume-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const input = join(exchangeDirectory, 'input');
	const output = join(exchangeDirectory, 'output');
	const edit = join(projectDirectory, 'project.tracktionedit');
	const launch = { executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state') };
	const source = 'a'.repeat(32);
	try {
		await Promise.all([mkdir(input, { recursive: true }), mkdir(output, { recursive: true })]);
		await writeFile(join(input, `${source}.wav`), wavFixture(48_000));
		const created = launchTracktionPeer({ ...launch, mode: 'create', sampleRate: 48_000 });
		try {
			const [track] = (await created.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			await created.request({ kind: 'importFile', revision: 0, trackId: track.id, asset: source, name: 'Attenuated', start: 0 });
			await created.request({ kind: 'save', revision: 1 });
		} finally { await created.close(); }
		const original = await readFile(edit, 'utf8');
		const authored = original.replace('</AUDIOCLIP>',
			'<EFFECTS><EFFECT type="filter"><PLUGIN type="volume" id="1020" volume="0.5" enabled="1"/></EFFECT></EFFECTS></AUDIOCLIP>');
		assert.notEqual(authored, original);
		await writeFile(edit, authored);
		let cold: Buffer | undefined;
		for (const identifier of ['b', 'c']) {
			const peer = launchTracktionPeer({ ...launch, mode: 'open' });
			try {
				const before = await peer.request({ kind: 'project', offset: 0 });
				const asset = identifier.repeat(32);
				await peer.request({ kind: 'render', revision: before.revision, asset });
				const pcm = waveData(await readFile(join(output, `${asset}.wav`)));
				assert.equal(pcm.length, 48_000 * 4);
				for (const frame of [2_400, 24_000, 45_600]) {
					assert.ok(Math.abs(pcm.readInt16LE(frame * 4) - 1_656) <= 1, 'the saved gain attenuates the left channel');
					assert.ok(Math.abs(pcm.readInt16LE(frame * 4 + 2) + 829) <= 1, 'the saved gain attenuates the right channel');
				}
				if (cold) assert.deepEqual(pcm, cold);
				cold = pcm;
				assert.deepEqual(await peer.request({ kind: 'project', offset: 0 }), before);
				await peer.request({ kind: 'save', revision: before.revision });
			} finally { await peer.close(); }
		}
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('a Tracktion whole mix uses the last audio clip and matches explicit range PCM', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-mix-'));
	const exchangeDirectory = join(root, 'exchange');
	const source = '1'.repeat(32);
	try {
		await mkdir(join(exchangeDirectory, 'input'), { recursive: true });
		await mkdir(join(exchangeDirectory, 'output'));
		await writeFile(join(exchangeDirectory, 'input', `${source}.wav`), wavFixture());
		const peer = launchTracktionPeer({ executable, mode: 'create', sampleRate: 48_000, exchangeDirectory,
			projectDirectory: join(root, 'project'), stateDirectory: join(root, 'settings') });
		try {
			const [first] = (await peer.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(first);
			const { itemId: lastTrack } = await peer.request({ kind: 'addTrack', revision: 0, name: 'Later track' });
			assert.ok(lastTrack);
			await peer.request({ kind: 'import', revision: 1, trackId: first.id, name: 'First clip', asset: source,
				start: 31, sourceOffset: 5, frames: 53 });
			await peer.request({ kind: 'setAutomationPoint', revision: 2, trackId: first.id, parameter: 'gainDb',
				index: null, frame: 1024, value: 0, curve: 0 });
			await peer.request({ kind: 'import', revision: 3, trackId: lastTrack, name: 'Last clip', asset: source,
				start: 537, sourceOffset: 7, frames: 56 });
			const whole = '2'.repeat(32);
			const range = '3'.repeat(32);
			await peer.request({ kind: 'render', revision: 4, asset: whole });
			await peer.request({ kind: 'render', revision: 4, asset: range, start: 0, end: 593 });
			const readPcm = async (asset: string) => waveData(await readFile(join(exchangeDirectory, 'output', `${asset}.wav`)));
			const pcm = await readPcm(whole);
			assert.equal(pcm.length, 593 * 4);
			assert.equal(pcm.readInt16LE(50 * 4), 4096);
			assert.equal(pcm.readInt16LE(100 * 4), 0);
			assert.equal(pcm.readInt16LE(557 * 4), 4096);
			assert.deepEqual(pcm, await readPcm(range));
			await peer.request({ kind: 'undo', revision: 4 });
			const shortened = '4'.repeat(32);
			await peer.request({ kind: 'render', revision: 5, asset: shortened });
			assert.equal((await readPcm(shortened)).length, 84 * 4, 'whole mix reacts to edits and excludes later automation');
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('desktop Tracktion render requests require either both bounds or neither', () => {
	const mix = { kind: 'render', revision: 2, sessionId: '1'.repeat(32) } as const;
	const range = { ...mix, start: 4, end: 8 };
	assert.deepEqual(readTracktionProjectRequest(mix), mix);
	assert.deepEqual(readTracktionProjectRequest(range), range);
	assert.throws(() => readTracktionProjectRequest({ ...mix, start: 4 }), /end/u);
	assert.throws(() => readTracktionProjectRequest({ ...mix, end: 8 }), /start/u);
	assert.throws(() => readTracktionProjectRequest({ ...mix, start: 4, end: 4 }), /empty/u);
});
