/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import type { Page } from 'playwright-core';

import { createDefaultMixerGraphV21, type MixerEdgeV21 } from '../../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../../src/common/editor/project-media-factory.ts';
import { exportScapeProject } from '../../src/common/editor/scape-project.js';
import { createProjectStore } from '../../src/common/editor/storage.js';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';
import { chooseDropdown, openExportDialog, waitForProjectActivation } from '../../tests/browser/audio-editor-test-helpers.js';
import { readWavePcm } from '../../tests/helpers/read-wave-pcm.ts';

const sampleRate = 48_000;
type StemExportWindow = Window & { tracktionStemArchive?: Blob };
type ArchiveOutput = 'Individual stems (split by tracks)' | 'Individual clips (split by clips)'
	| 'Chapters (split by markers)' | 'Chapters (split by labels)';

export async function openTracktionStemExport(page: Page) {
	return openArchiveExport(page, await stemFixture(), 'tracktion-routed-stems', 'Routed stems', 'Individual stems (split by tracks)');
}

export async function openArchiveExport(page: Page, archive: Blob, projectId: string, title: string, output: ArchiveOutput) {
	const dialog = await openProjectExport(page, archive, projectId, title);
	await chooseDropdown(page, dialog.getByRole('group', { name: 'Output', exact: true }), output);
	return dialog;
}

export async function openProjectExport(page: Page, archive: Blob, projectId: string, title: string) {
	const editor = page.locator('#kw-audio-editor-design-system[data-audio-editor-bound="true"]');
	await editor.locator('[data-aup4-input]').setInputFiles({ name: `${title}.sscape`, mimeType: 'application/zip',
		buffer: Buffer.from(await archive.arrayBuffer()) });
	await editor.and(page.locator(`[data-project-id="${projectId}"]`)).waitFor();
	await waitForProjectActivation(editor);
	return openExportDialog(page, editor);
}

export async function verifyDirectDesktopTracktionStems(page: Page) {
	await verifyTracktionStemArchive(await exportDesktopArchive(page, () => openTracktionStemExport(page)));
}

export async function openTracktionMusicalClipExport(page: Page) {
	const source = createAudioSource({ id: 'source', sampleRate, frameCount: 90_000, channelCount: 1, chunkFrames: 45_000 });
	const project = createSoundscaperProject({ id: 'tracktion-musical-delivery', sampleRate, sources: [source], master: { gain: .125 },
		tempoMap: { mode: 'musical', events: [{ id: 'start', beat: 0, bpm: 120 }, { id: 'slower', beat: { num: 19, den: 4 }, bpm: 90 }] },
		tracks: [createAudioTrack({ id: 'programme', name: 'Programme', clipIds: ['clip'] })],
		clips: [createAudioClip({ id: 'clip', sourceId: source.id, sourceDurationFrames: source.frameCount,
			anchor: 'musical', musicalExtent: 'beat', musicalStartBeat: { num: 4, den: 1 }, musicalDurationBeats: { num: 3, den: 1 } })],
		automationLanes: [{ id: 'pan', address: { kind: 'strip', strip: { kind: 'track', id: 'programme' }, parameterId: 'pan' },
			timebase: 'musical-beats', points: [{ id: 'left', position: { num: 4, den: 1 }, value: -1 },
				{ id: 'right', position: { num: 7, den: 1 }, value: 1 }], segments: [{ kind: 'linear' }] }],
	});
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: crypto.randomUUID() });
	try {
		const writer = await store.beginSourceWrite(source.storageKey, source);
		const samples = new Float32Array(source.chunkFrames).fill(.5);
		await writer.write([samples]);
		await writer.write([samples]);
		await writer.commit();
		const { blob } = await exportScapeProject(project, store);
		assert.ok(blob);
		return openArchiveExport(page, blob, project.id, 'Musical clip', 'Individual clips (split by clips)');
	} finally { await store.close(); }
}

export async function verifyTracktionMusicalClipArchive(bytes: Uint8Array) {
	const zip = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
	try {
		const [clip, ...otherClips] = (await zip.getEntries()).filter(entry => entry.filename.endsWith('.wav'));
		assert.ok(clip && !clip.directory);
		assert.equal(otherClips.length, 0);
		const { channels } = readWavePcm(await clip.getData(new Uint8ArrayWriter()));
		assert.deepEqual(channels.map(channel => channel.length), [90_000, 90_000]);
		const [left, right] = channels;
		assert.ok(left && right);
		assert.ok(left[0]! > .48, 'The delivery starts at the clip and bypasses the project master.');
		assert.ok(Math.abs(right[18_000]! - .5 * Math.sin(Math.PI / 8)) < .015, 'The pan reaches its beat-linear value at the tempo change.');
		assert.ok(right.at(-1)! > .48, 'The pan reaches the right at the end of the clip.');
	} finally { await zip.close(); }
}

export async function exportDesktopArchive(page: Page, open: () => ReturnType<typeof openArchiveExport>) {
	await page.evaluate(() => {
		delete (window as StemExportWindow).tracktionStemArchive;
		Object.defineProperty(window, 'showSaveFilePicker', { configurable: true,
			async value({ suggestedName }: { suggestedName: string }) {
				return { name: suggestedName, async createWritable() {
					const chunks: Uint8Array<ArrayBuffer>[] = [];
					return {
						async write(chunk: Uint8Array | Blob) {
							chunks.push(chunk instanceof Blob ? new Uint8Array(await chunk.arrayBuffer()) : Uint8Array.from(chunk));
						},
						async close() { (window as StemExportWindow).tracktionStemArchive = new Blob(chunks, { type: 'application/zip' }); },
						async abort() { chunks.length = 0; },
					};
				} };
			},
		});
	});
	const dialog = await open();
	const download = dialog.locator('[data-export-download]');
	const previous = await download.count() ? await download.getAttribute('href') : null;
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	await page.waitForFunction((prior) => {
		const href = document.querySelector('[data-export-download]')?.getAttribute('href');
		return (window as StemExportWindow).tracktionStemArchive?.size || (href?.startsWith('blob:') && href !== prior);
	}, previous);
	const bytes = await page.evaluate(async () => {
		const saved = (window as StemExportWindow).tracktionStemArchive;
		const archive = saved ?? await (await fetch(document.querySelector<HTMLAnchorElement>('[data-export-download]')!.href)).blob();
		return Array.from(new Uint8Array(await archive.arrayBuffer()));
	});
	return Uint8Array.from(bytes);
}

export async function verifyTracktionStemArchive(bytes: Uint8Array) {
	const archive = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
	try {
		const entries = await archive.getEntries();
		assert.equal(entries.filter(entry => entry.filename.endsWith('.wav')).length, 2);
		const returnSamples = [.03125, -.0625];
		const programme = (panned: readonly number[], fader: number) => panned.map((sample, index) => sample * fader * .5 + returnSamples[index]!);
		const right = programme([.25 * Math.SQRT1_2, -.5 + .25 * Math.SQRT1_2], .5);
		const left = programme([.25 - .5 * Math.SQRT1_2, -.5 * Math.SQRT1_2], .25);
		const sendOnly = [.5 * Math.SQRT1_2 * .25 * .75 * .25, .5 * Math.SQRT1_2 * .25 * .75 * .25];
		await checkStem('Programme', right, left);
		await checkStem('Muted-stem', sendOnly, sendOnly);

		async function checkStem(name: string, first: readonly number[], second: readonly number[]) {
			const entry = entries.find(entry => entry.filename.toLowerCase().includes(name.toLowerCase()));
			assert.ok(entry && !entry.directory, `The archive includes ${name}.`);
			const wave = readWavePcm(await entry.getData(new Uint8ArrayWriter()));
			assert.equal(wave.sampleRate, sampleRate);
			assert.deepEqual(wave.channels.map(channel => channel.length), [sampleRate, sampleRate]);
			for (const [frame, expected] of [[5_203, first], [32_019, second]] as const) {
				assert.ok(wave.channels.every((channel, index) => Math.abs(channel[frame]! - expected[index]!) < 2e-6),
					`${name} frame ${frame} was ${wave.channels.map(channel => channel[frame]).join(', ')}, expected ${expected.join(', ')}.`);
			}
		}
	} finally { await archive.close(); }
}

async function stemFixture() {
	const sources = ['programme', 'muted'].map((id, index) => createAudioSource({ id, name: id, sampleRate,
		frameCount: sampleRate, channelCount: index === 0 ? 2 : 1, chunkFrames: sampleRate }));
	const clips = sources.map(source => createAudioClip({ id: `${source.id}-clip`, sourceId: source.id,
		durationFrames: sampleRate, sourceDurationFrames: sampleRate, fadeInFrames: 0, fadeOutFrames: 0 }));
	const tracks = [createAudioTrack({ id: 'programme', name: 'Programme', clipIds: ['programme-clip'], gain: .5, pan: .5, solo: true }),
		createAudioTrack({ id: 'muted', name: 'Muted-stem', clipIds: ['muted-clip'], gain: .25, mute: true })];
	const mixer = createDefaultMixerGraphV21(tracks);
	const group = { id: 'group', name: 'Programme group', color: '#506070', gain: .5, pan: 0, mute: false, solo: false,
		collapsed: false, effectsActive: true, effects: [], channelCount: 2 };
	const aux = { ...group, id: 'aux', name: 'Aux return', gain: .25 };
	const project = createSoundscaperProject({ id: 'tracktion-routed-stems', sources, clips, tracks,
		master: { gain: .25, effects: [{ id: 'master-delay', type: 'delay', enabled: true, params: { mix: 1, time: .25 } }] },
		automationLanes: ([['gain', .25], ['pan', -.5]] as const).map(([parameterId, next]) => ({
			id: parameterId, address: { kind: 'strip', strip: { kind: 'track', id: 'programme' }, parameterId },
			timebase: 'absolute-samples', points: [{ id: 'initial', position: 0, value: .5 }, { id: 'step', position: 24_000, value: next }],
			segments: [{ kind: 'hold' }],
		})),
		mixer: { ...mixer, groups: [group], sends: [aux], edges: [
			...mixer.edges.map(edge => edge.source.kind !== 'track' ? edge : edge.source.id === 'programme'
				? { ...edge, destination: { kind: 'mixer-node', id: group.id } } : { ...edge, level: 0 }),
			{ id: 'send', kind: 'send', source: { kind: 'track', id: 'programme' }, destination: { kind: 'mixer-node', id: aux.id },
				position: 'pre-fader', level: .5, enabled: true, channelMap: [0, 1] },
			{ id: 'send-only', kind: 'send', source: { kind: 'track', id: 'muted' }, destination: { kind: 'mixer-node', id: aux.id },
				position: 'post-fader', level: .75, enabled: true, channelMap: [0, 1] },
			...[group, aux].map(bus => ({ id: `${bus.id}-main`, kind: 'assignment', source: { kind: 'mixer-node', id: bus.id },
				destination: { kind: 'master' }, position: 'post-fader', level: 1, enabled: true, channelMap: [0, 1] })),
		] },
	});
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: crypto.randomUUID() });
	try {
		for (const [index, samples] of [[.25, -.5], [.5]].entries()) {
			const source = sources[index]!;
			const writer = await store.beginSourceWrite(source.storageKey, source);
			await writer.write(samples.map(sample => new Float32Array(sampleRate).fill(sample)));
			await writer.commit();
		}
		const { blob } = await exportScapeProject(project, store);
		assert.ok(blob);
		return blob;
	} finally { await store.close(); }
}

export async function verifyDirectDesktopTracktionGateStems(page: Page) {
	const id = 'tracktion-gate-stems';
	await verifyTracktionGateArchive(await exportDesktopArchive(page, async () =>
		openArchiveExport(page, await gateFixture(id, false), id, 'Gate stems', 'Individual stems (split by tracks)')));
}

export async function verifyDirectDesktopTracktionGateClips(page: Page) {
	const id = 'tracktion-gate-clips';
	await verifyTracktionGateArchive(await exportDesktopArchive(page, async () =>
		openArchiveExport(page, await gateFixture(id, true), id, 'Gate clips', 'Individual clips (split by clips)')));
}

async function verifyTracktionGateArchive(bytes: Uint8Array) {
	const archive = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
	try {
		const entries = (await archive.getEntries()).filter(entry => entry.filename.endsWith('.wav'));
		assert.equal(entries.length, 3);
		assert.ok(entries.some(entry => entry.filename.toLowerCase().includes('programme')));
		for (const entry of entries) {
			assert.ok(!entry.directory);
			const { channels } = readWavePcm(await entry.getData(new Uint8ArrayWriter()));
			const programme = entry.filename.toLowerCase().includes('programme');
			for (const [frame, gain] of [[8_000, .25], [24_000, 1], [40_000, .25]] as const) {
				const expected = programme ? [.125 * gain, .25 * gain] : [0, 0];
				assert.ok(channels.every((channel, index) => Math.abs(channel[frame]! - expected[index]!) < 2e-6),
					`${entry.filename} frame ${frame} was ${channels.map(channel => channel[frame]).join(', ')}, expected ${expected.join(', ')}.`);
			}
		}
	} finally { await archive.close(); }
}

async function gateFixture(id: string, mutePost: boolean) {
	const sources = ['programme', 'pre', 'post'].map((id, index) => createAudioSource({ id, name: id, sampleRate,
		frameCount: sampleRate, channelCount: index === 0 ? 2 : 1, chunkFrames: sampleRate }));
	const clips = sources.map(source => createAudioClip({ id: `${source.id}-clip`, title: `${source.id} clip`, sourceId: source.id,
		durationFrames: sampleRate, sourceDurationFrames: sampleRate, fadeInFrames: 0, fadeOutFrames: 0 }));
	const tracks = [
		createAudioTrack({ id: 'programme', name: 'Programme', clipIds: ['programme-clip'], effects: [
			{ id: 'gate', type: 'gate', enabled: true, params: { threshold: -12, rangeDb: -12.041199826559248, attack: 0, release: .01, hold: 0 } },
		] }),
		createAudioTrack({ id: 'pre', name: 'Pre-fader key', clipIds: ['pre-clip'], mute: true }),
		createAudioTrack({ id: 'post', name: 'Post-fader key', clipIds: ['post-clip'], pan: 1, mute: mutePost }),
	];
	const mixer = createDefaultMixerGraphV21(tracks);
	const sidechain = (id: string, position: MixerEdgeV21['position']): MixerEdgeV21 => ({
		id: `${id}-key`, kind: 'sidechain', source: { kind: 'track', id },
		destination: { kind: 'effect-sidechain', strip: { kind: 'track', id: 'programme' }, effectId: 'gate' },
		position, level: 1, enabled: true, channelMap: [0, 0],
	});
	const project = createSoundscaperProject({ id, sources, clips, tracks, master: { gain: .125 }, mixer: { ...mixer, edges: [
		...mixer.edges.map(edge => edge.source.kind === 'track' && edge.source.id !== 'programme' ? { ...edge, level: 0 } : edge),
		sidechain('pre', 'pre-fader'), sidechain('post', 'post-fader'),
	] } });
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: crypto.randomUUID() });
	try {
		for (const [index, source] of sources.entries()) {
			const writer = await store.beginSourceWrite(source.storageKey, source);
			await writer.write(index === 0 ? [.125, .25].map(sample => new Float32Array(sampleRate).fill(sample))
				: [new Float32Array(sampleRate).fill(.1875, 16_000, 32_000)]);
			await writer.commit();
		}
		const { blob } = await exportScapeProject(project, store);
		assert.ok(blob);
		return blob;
	} finally { await store.close(); }
}
