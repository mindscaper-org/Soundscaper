/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseNestedCommandAction, disableNativeSavePicker, waitForProjectActivation } from './audio-editor-test-helpers.js';
import { exportSamples } from './helpers/round2-audio-export.js';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../../src/common/editor/project-media-factory.ts';
import { createProjectStore } from '../../src/common/editor/storage.js';
import { exportScapeProject } from '../../src/common/editor/scape-project.js';
import { autoDuckProject } from '../../native/soundscaper-tracktion/tests/auto_duck_fixture.ts';
import { tracktionAudioFixtureArchive } from '../helpers/tracktion-wide-rack-archive.ts';

async function burstProject(wet, beforeGap, grouped) {
	const source = createAudioSource({ id: 'source', sampleRate: 48_000, frameCount: 96_000, channelCount: 1 });
	const groupId = grouped ? 'room' : null;
	const project = createSoundscaperProject({ id: `cut-wet-${wet}-${beforeGap}${grouped ? '-grouped' : ''}`, sampleRate: 48_000, sources: [source],
		clips: [createAudioClip({ id: 'clip', title: 'Burst', sourceId: source.id, durationFrames: 96_000, sourceDurationFrames: 96_000, groupId }),
			...(grouped ? [createAudioClip({ id: 'peer', title: 'Quiet lead-in', sourceId: source.id,
				durationFrames: 4_800, sourceDurationFrames: 4_800, groupId })] : [])],
		tracks: [createAudioTrack({ id: 'track', name: 'Programme', clipIds: ['clip'], effects: wet
			? [{ id: 'echo', type: 'delay', enabled: true, params: { mix: 1, time: .5, feedback: 0 } }] : [] }),
			...(grouped ? [createAudioTrack({ id: 'peer-track', name: 'Room', clipIds: ['peer'] })] : [])],
		selection: { startFrame: 24_000, endFrame: 48_000, trackIds: ['track'], clipIds: [] } });
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: crypto.randomUUID() });
	try {
		const writer = await store.beginSourceWrite(source.storageKey, source);
		const burstStart = beforeGap ? 12_000 : 36_000;
		for (let offset = 0; offset < 96_000; offset += source.chunkFrames) {
			await writer.write([Float32Array.from({ length: Math.min(source.chunkFrames, 96_000 - offset) }, (_, index) => {
				const frame = offset + index;
				return frame >= burstStart && frame < burstStart + 2_400 ? .25 * Math.sin(2 * Math.PI * 512 * frame / 48_000) : 0;
			})]);
		}
		await writer.commit();
		return { project, blob: (await exportScapeProject(project, store)).blob };
	} finally { await store.close(); }
}

for (const [wet, beforeGap, grouped = false] of [[false, false], [true, false], [true, true], [true, true, true]]) {
	test(`Cut Preview matches actual Cut then WAV with wet=${wet}, retained burst=${beforeGap}${grouped ? ', grouped clips' : ''}`, async ({ page }) => {
		await page.addInitScript(() => {
			globalThis.__cutPreviewBuffers = [];
			globalThis.__cutPreviewCommands = [];
			const postMessage = Worker.prototype.postMessage;
			Worker.prototype.postMessage = function (message, ...args) {
				const { kind, start, end } = message?.request ?? {};
				if (kind === 'deleteRange' || kind === 'renderPcm') globalThis.__cutPreviewCommands.push({ kind, start, end });
				return Reflect.apply(postMessage, this, [message, ...args]);
			};
			const start = AudioBufferSourceNode.prototype.start;
			AudioBufferSourceNode.prototype.start = function (...args) {
				if (this.context instanceof AudioContext && this.buffer) {
					globalThis.__cutPreviewBuffers.push(Array.from(this.buffer.getChannelData(0)));
				}
				return Reflect.apply(start, this, args);
			};
		});
		const { project, blob } = await burstProject(wet, beforeGap, grouped);
		await disableNativeSavePicker(page);
		const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
		await editor.locator('[data-aup4-input]').setInputFiles({ name: 'Burst.sscape', mimeType: 'application/zip', buffer: Buffer.from(await blob.arrayBuffer()) });
		await expect(editor).toHaveAttribute('data-project-id', project.id);
		await waitForProjectActivation(editor);
		const programme = await exportSamples(page, editor);
		expect(programme.some(sample => Math.abs(sample) > .1), 'the original programme has a real audible burst').toBe(true);
		const commandCount = await page.evaluate(() => globalThis.__cutPreviewCommands.length);
		await editor.getByRole('button', { name: 'Play options', exact: true }).click();
		await page.getByRole('menu', { name: 'Play options', exact: true }).getByRole('menuitem', { name: 'Cut preview', exact: true }).click();
		await expect.poll(() => page.evaluate(() => globalThis.__cutPreviewBuffers.length)).toBeGreaterThan(0);
		const preview = await page.evaluate(() => globalThis.__cutPreviewBuffers.at(-1));
		expect(preview.length).toBe(72_000);
		expect(await page.evaluate((offset) => globalThis.__cutPreviewCommands.slice(offset), commandCount)).toEqual([
			{ kind: 'deleteRange', start: 24_000, end: 48_000 },
			{ kind: 'renderPcm', start: 0, end: 72_000 },
		]);
		await editor.getByRole('button', { name: 'Stop', exact: true }).click();
		await chooseNestedCommandAction(page, editor, 'Edit', ['Cut', 'Cut']);
		const cut = await exportSamples(page, editor);
		const cutPeak = cut.reduce((maximum, sample) => Math.max(maximum, Math.abs(sample)), 0);
		const previewPeak = preview.reduce((maximum, sample) => Math.max(maximum, Math.abs(sample)), 0);
		if (beforeGap) {
			expect(cutPeak).toBeGreaterThan(.1);
			expect(previewPeak, 'retained input must keep driving the delay across the cut').toBeGreaterThan(.1);
		} else {
			expect(cutPeak).toBeLessThan(1e-6);
			expect(previewPeak, 'removed input must not leak through wet history').toBeLessThan(1e-6);
		}
		const difference = preview.reduce((maximum, sample, frame) => Math.max(maximum, Math.abs(sample - cut[frame])), 0);
		expect(difference, 'native preview PCM must match the actual edit, allowing only WAV quantization and dither').toBeLessThan(1e-6);
	});
}

for (const scope of ['track', 'clip']) test(`Cut preview retains the ${scope} Auto Duck detector without playing its programme`, async ({ page }) => {
	const { project: fixture, takes, expected, frames } = autoDuckProject(false, scope, scope === 'clip' ? 7_000 : 0);
	const project = createSoundscaperProject({ ...fixture, tracks: fixture.tracks.map(track => ({ ...track, mute: false })),
		selection: { startFrame: 10_000, endFrame: 12_000, trackIds: ['programme'], clipIds: [] },
	});
	const file = await tracktionAudioFixtureArchive(project, takes, 'Cut preview detector');
	await page.addInitScript(() => {
		globalThis.__cutPreviewDetector = null;
		const start = AudioBufferSourceNode.prototype.start;
		AudioBufferSourceNode.prototype.start = function (...args) {
			if (this.context instanceof AudioContext && this.buffer) {
				globalThis.__cutPreviewDetector = { length: this.buffer.length,
					samples: [0, 1].map(channel => this.buffer.getChannelData(channel)[7_600]) };
			}
			return Reflect.apply(start, this, args);
		};
	});
	const editor = await bootEditor(page, '/embed/en/');
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	await editor.getByRole('button', { name: 'Play options', exact: true }).click();
	await page.getByRole('menu', { name: 'Play options', exact: true }).getByRole('menuitem', { name: 'Cut preview', exact: true }).click();
	const read = () => page.evaluate(() => globalThis.__cutPreviewDetector);
	await expect.poll(read).not.toBeNull();
	const preview = await read();
	expect(preview.length).toBe(frames - 2_000);
	for (const [channel, plane] of expected.entries()) expect(preview.samples[channel]).toBeCloseTo(plane[7_600], 5);
});
