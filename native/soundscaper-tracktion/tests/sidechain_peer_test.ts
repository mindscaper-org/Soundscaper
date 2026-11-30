/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';
import { buildLegacyTracktionEdit } from '../../../src/soundscaper/tracktion-legacy-edit.ts';
import { projectTracktionMix, readTracktionMixProject } from '../../../src/soundscaper/tracktion-mix-project.ts';
import { autoDuckProject } from './auto_duck_fixture.ts';
import { assertSidechainRender, sidechainProjectEntries } from './sidechain_fixture.ts';
import { pcm16Fixture, waveData } from './wave_fixture.ts';

test('Tracktion renders a sidechain detector with no direct output', async () => {
	assertSidechainRender(await render(sidechainProjectEntries()));
});

test('Tracktion Gate opens and closes on an external detector', async () => {
	const entries = sidechainProjectEntries();
	const edit = Buffer.from(entries['project.tracktionedit']!).toString().replace(
		/type="compressor"[^>]+/u,
		'type="soundscaperGate" enabled="1" sidechainSourceID="20" threshold="-20" rangeDb="-12.041199826559248" attack="0" release="0.01" hold="0"',
	);
	entries['project.tracktionedit'] = Buffer.from(edit);
	const pcm = await render(entries);
	for (let channel = 0; channel < 2; ++channel) {
		assert.deepEqual([8_000, 24_000, 40_000].map(frame => pcm.readInt16LE(frame * 4 + channel * 2)), [512, 2048, 512]);
	}
});

test('a selected mono Tracktion render omits other lanes and ignores pan without losing fader gain', async () => {
	const sampleRate = 48_000, frames = 2_384;
	const ids = ['target', 'other'];
	const project = createSoundscaperProject({ sampleRate, masterChannels: 1,
		sources: ids.map(id => ({ id, sampleRate, frameCount: frames, channelCount: 1 })),
		tracks: ids.map(id => ({ id, type: 'audio', clipIds: [id], gain: .5, pan: 1 })),
		clips: ids.map(id => ({ id, sourceId: id, durationFrames: frames })),
	});
	const scoped = readTracktionMixProject(projectTracktionMix(project, { trackId: 'target', includeMaster: false, respectMuteSolo: false }));
	assert.ok(scoped);
	const { edit, media } = buildLegacyTracktionEdit(scoped, { includeTrackPan: false, timelineOnly: true });
	const entries: Record<string, Uint8Array> = { 'project.tracktionedit': Buffer.from(edit) };
	for (const id of ids) entries[media.get(id)!.path] = pcm16Fixture([new Float32Array(frames).fill(id === 'target' ? .25 : -.875)], sampleRate);
	const output = await render(entries);
	assert.equal(output.length, frames * 4);
	for (const frame of [0, 127, 331, 1_537, frames - 1]) assert.equal(output.readInt16LE(frame * 4), 4096);
});

for (const [label, explicit, scope, clipStart] of [['explicit routing', true, 'track', 0], ['a saved control track', false, 'track', 0],
	['a clip control track', false, 'clip', 0], ['a clip moved into an active duck region', false, 'clip', 7_000]] as const) {
	test(`Tracktion Auto Duck uses the first detector channel with ${label}`, async () => {
		const { project, takes, frames, expected } = autoDuckProject(explicit, scope, clipStart);
		const { edit, media } = buildLegacyTracktionEdit(project);
		const entries: Record<string, Uint8Array> = { 'project.tracktionedit': Buffer.from(edit) };
		for (const { source, pcm } of takes) {
			const item = media.get(source.id);
			assert.ok(item);
			entries[item.path] = pcm16Fixture(pcm, source.sampleRate);
		}
		const output = await render(entries);
		assert.equal(output.length, frames * 4);
		for (const [channel, plane] of expected.entries()) {
			for (const [frame, sample] of plane.entries()) {
				const actual = output.readInt16LE(frame * 4 + channel * 2);
				assert.ok(Math.abs(actual - Math.round(sample * 32_768)) <= 1, `channel ${channel}, frame ${frame}: ${actual} versus ${sample}`);
			}
		}
	});
}

for (const fromMaster of [false, true]) test(`A Soundscaper ${fromMaster ? 'Master pre-fader ' : ''}sidechain level lane controls only the Tracktion detector`, async () => {
	const sourceIds = ['program', 'key'];
	const key = { kind: 'track', id: 'key' } as const;
	const master = { kind: 'master' } as const;
	const gate = { id: 'gate', type: 'gate', enabled: true, params: { threshold: -20, rangeDb: -12.041199826559248,
		attack: 0, release: .01, hold: 0 } };
	const base = createSoundscaperProject({ sampleRate: 48_000,
		sources: sourceIds.map(id => ({ id, sampleRate: 48_000, frameCount: 48_000, channelCount: 2 })),
		tracks: [{ id: 'program', type: 'audio', clipIds: ['program'], effects: [gate] }, { id: key.id, type: 'audio', clipIds: ['key'], mute: !fromMaster }],
		clips: sourceIds.map(id => ({ id, sourceId: id, durationFrames: 48_000, sourceDurationFrames: 48_000 })) });
	const main = { kind: 'output', id: base.mixer.outputs[0]!.id } as const;
	const programme = fromMaster ? base.mixer.edges.map(edge => edge.source.kind === 'track' && edge.source.id === 'program'
		? { ...edge, destination: main } : edge) : base.mixer.edges;
	const detector = { id: 'detector', kind: 'sidechain', source: fromMaster ? master : key,
		destination: { kind: 'effect-sidechain', strip: { kind: 'track', id: 'program' }, effectId: gate.id },
		position: 'pre-fader', level: 0, enabled: true, channelMap: [0, 1] };
	const edges = [...programme, detector,
		...(fromMaster ? [{ ...detector, id: 'silent-detector-tap', channelMap: [1, 0] }] : [])];
	const project = createSoundscaperProject({ ...base, master: { ...base.master, mute: fromMaster },
		mixer: { ...base.mixer, edges }, automationLanes: [
		{ id: 'detector-level', address: { kind: 'edge', edgeId: 'detector', parameterId: 'level' }, timebase: 'absolute-samples',
			points: [{ id: 'off', position: 0, value: 0 }, { id: 'on', position: 24_000, value: 1 }], segments: [{ kind: 'hold' }] },
	] });
	const { edit, media } = buildLegacyTracktionEdit(project);
	const original = sidechainProjectEntries();
	const entries: Record<string, Uint8Array> = { 'project.tracktionedit': Buffer.from(edit) };
	for (const [id, code] of [['program', 'ab'], ['key', 'ce']] as const) {
		const item = media.get(id);
		assert.ok(item);
		const wave = original[`media/${code.repeat(16)}.wav`];
		assert.ok(wave);
		entries[item.path] = wave;
	}
	const pcm = await render(entries);
	for (let channel = 0; channel < 2; ++channel) {
		assert.deepEqual([8_000, 21_000, 24_010, 40_000].map(frame => pcm.readInt16LE(frame * 4 + channel * 2)), [512, 512, 2048, 512]);
	}
});

async function render(entries: Record<string, Uint8Array>): Promise<Buffer> {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable, 'Build the Tracktion peer first.');
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-sidechain-'));
	const projectDirectory = join(root, 'Edit');
	const exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		await Promise.all(Object.entries(entries).map(([path, data]) => writeFile(join(projectDirectory, path), data)));
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			const asset = 'a1'.repeat(16);
			await peer.request({ kind: 'render', revision: 0, asset });
			return waveData(await readFile(join(output, `${asset}.wav`)));
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
}
