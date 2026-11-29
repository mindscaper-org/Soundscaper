/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseDropdown, chooseFileAction, closeDialog, disableNativeSavePicker, openExportDialog, readDownloadBytes, waitForProjectActivation } from './audio-editor-test-helpers.js';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../../src/common/editor/project-media-factory.ts';
import { createProjectStore } from '../../src/common/editor/storage.js';
import { exportScapeProject } from '../../src/common/editor/scape-project.js';
import { inspectWavBlobPcm } from '../../src/common/editor/wav-import.js';
import { createWavBlobPcmChunkReader } from '../../src/common/editor/wav-pcm-chunk-reader.ts';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';

test.use({ bypassCSP: true });

test('mono projects keep panners and routes through Tracktion playback and WAV export', async ({ page }) => {
	test.setTimeout(140_000);
	await disableNativeSavePicker(page);
	await installTracktionListeningCapture(page);
	await observeTracktionRenders(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	const positions = [{ track: 1, master: 0 }, { track: -1, master: 0 }, { track: 0, master: 1 },
		{ track: 0, master: -1 }, { track: 0, master: 0 }, { track: 0, master: 0, automated: 'track' },
		{ track: 0, master: 0, automated: 'master' },
		{ track: .4, master: -.2, inputChannel: 0 }, { track: -.3, master: .2, inputChannel: 1 },
		{ track: 1, master: 0, bus: 'pre-fader' }, { track: 1, master: 0, bus: 'post-fader' },
		{ track: .5, master: 0, bus: 'group' }];
	for (const [stream, pan] of positions.entries()) {
		await test.step(`track ${pan.track}, master ${pan.master}, automation ${pan.automated ?? 'none'}, bus ${pan.bus ?? 'none'}, input ${pan.inputChannel ?? 'mono'}`, async () => {
			const source = createAudioSource({ id: 'voice', sampleRate: 48_000, channelCount: pan.inputChannel === undefined ? 1 : 2, frameCount: 24_000 });
			const base = createSoundscaperProject({ id: `mono-pan-${stream}`, masterChannels: 1,
				sources: [source], clips: [createAudioClip({ id: 'voice-clip', sourceId: source.id, durationFrames: source.frameCount, sourceDurationFrames: source.frameCount })],
				tracks: [createAudioTrack({ id: 'voice-track', pan: pan.track, clipIds: ['voice-clip'] })],
				master: { gain: 1, pan: pan.master, mute: false, solo: false, effectsActive: true, effects: [] },
				automationLanes: pan.automated ? [{ id: 'pan', address: { kind: 'strip',
					strip: pan.automated === 'track' ? { kind: 'track', id: 'voice-track' } : { kind: 'master' }, parameterId: 'pan' },
					timebase: 'absolute-samples', points: [{ id: 'left', position: 0, value: -1 }, { id: 'right', position: 24_000, value: 1 }], segments: [{ kind: 'linear' }] }] : [],
			});
			const project = createSoundscaperProject({ ...base, mixer: routedMonoMixer(base, pan) });
			const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: project.id });
			let blob;
			try {
				const writer = await store.beginSourceWrite(source.storageKey, source);
				await writer.write(Array.from({ length: source.channelCount }, (_, channel) =>
					new Float32Array(source.frameCount).fill((channel + 1) * .1))); await writer.commit();
				blob = (await exportScapeProject(project, store)).blob;
			} finally { await store.close(); }
			const choosing = page.waitForEvent('filechooser'); await chooseFileAction(page, editor, 'Open');
			await (await choosing).setFiles({ name: 'Mono pan.sscape', mimeType: 'application/zip', buffer: Buffer.from(await blob.arrayBuffer()) });
			await expect(editor).toHaveAttribute('data-project-id', project.id);
			await waitForProjectActivation(editor);
			const expected = [3_000, 12_000, 21_000].map(frame => referenceMonoMix(pan, frame));
			for (const sample of expected) expect(sample).toBeGreaterThan(.02);
			const play = editor.getByRole('button', { name: 'Play', exact: true });
			await play.click();
			await expect.poll(() => page.evaluate(index => globalThis.__tracktionListening.streams[index]?.length ?? 0, stream)).toBe(source.frameCount);
			await expect(play).toBeVisible();
			const heard = await page.evaluate(index => [3_000, 12_000, 21_000].map(frame => globalThis.__tracktionListening.streams[index][frame]), stream);
			for (const [index, sample] of heard.entries()) expect(sample).toBeCloseTo(expected[index], 5);
			const dialog = await openExportDialog(page, editor);
			await chooseDropdown(page, dialog.locator('[data-export-field="format"]'), 'WAV');
			await dialog.getByRole('button', { name: 'Export', exact: true }).click();
			const link = dialog.locator('[data-export-download]'); await expect(link).toBeVisible();
			const file = new Blob([await readDownloadBytes(page, link)]);
			const descriptor = await inspectWavBlobPcm(file);
			expect(descriptor.channelCount).toBe(1); expect(descriptor.frameCount).toBe(source.frameCount);
			const samples = (await createWavBlobPcmChunkReader(file, { descriptor }).readChunk(0)).channels[0];
			for (const [index, frame] of [3_000, 12_000, 21_000].entries()) expect(samples[frame]).toBeCloseTo(expected[index], 5);
			expect(await page.evaluate(() => globalThis.tracktionRenderRanges.at(-1))).toEqual({ start: 0, end: source.frameCount });
			expect(await page.evaluate(() => globalThis.tracktionRenderRanges.length)).toBe(stream + 1);
			await closeDialog(dialog);
		});
	}
});

function routedMonoMixer(project, setting) {
	const mixer = project.mixer;
	const [track, main] = mixer.edges;
	if (setting.inputChannel !== undefined) return { ...mixer, edges: [{ ...track, channelMap: [setting.inputChannel] }, main] };
	if (!setting.bus) return mixer;
	const group = setting.bus === 'group';
	const bus = { kind: 'mixer-node', id: 'bus' };
	const strip = { id: bus.id, name: 'Bus', color: '#506070', gain: 1, pan: 0, mute: false, solo: false,
		collapsed: false, effectsActive: true, effects: [], channelCount: group ? 2 : 1 };
	return { ...mixer, ...(group ? { groups: [strip] } : { sends: [strip] }),
		edges: [main,
			{ ...track, destination: bus, kind: group ? 'assignment' : 'send',
				position: group ? 'post-fader' : setting.bus, channelMap: group ? [0, 0] : [0] },
			...(group ? [] : [{ ...track, id: 'direct', level: 0 }]),
			{ ...track, id: 'bus-main', source: bus, channelMap: [0] }],
	};
}

function referenceMonoMix(values, frame) {
	// Equal-power panning and the Web Audio stereo-to-mono speaker downmix.
	const ramp = -1 + 2 * frame / 24_000;
	const trackPan = values.automated === 'track' ? ramp : values.track;
	const masterPan = values.automated === 'master' ? ramp : values.master;
	const monoPan = (sample, pan) => {
		const angle = (pan + 1) * Math.PI / 4;
		return [sample * Math.cos(angle), sample * Math.sin(angle)];
	};
	const fold = ([left, right]) => (left + right) / 2;
	const track = monoPan(.1, trackPan);
	let signal;
	if (values.inputChannel !== undefined) {
		const angle = Math.abs(trackPan) * Math.PI / 2;
		const pair = trackPan < 0 ? [.1 + .2 * Math.sin(angle), .2 * Math.cos(angle)]
			: [.1 * Math.cos(angle), .2 + .1 * Math.sin(angle)];
		signal = pair[values.inputChannel];
	} else if (values.bus === 'group') signal = track[0];
	else {
		signal = values.bus === 'pre-fader' ? .1 : fold(track);
		if (values.bus) signal = fold(monoPan(signal, 0));
	}
	return fold(monoPan(signal, masterPan));
}
