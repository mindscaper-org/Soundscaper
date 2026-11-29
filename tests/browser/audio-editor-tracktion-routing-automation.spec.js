/* SPDX-License-Identifier: AGPL-3.0-only */

import { createAudioClip, createAudioSource, createAudioTrack } from '../../src/common/editor/project-media-factory.ts';
import { exportScapeProject } from '../../src/common/editor/scape-project.js';
import { createProjectStore } from '../../src/common/editor/storage.js';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';
import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, disableNativeSavePicker, waitForProjectActivation } from './audio-editor-test-helpers.js';
import { exportSamples } from './helpers/round2-audio-export.js';
import { chooseTrackMenuAction } from './helpers/track-menu.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';

test.use({ browserCoverage: false, bypassCSP: true });

test('Tracktion plays and exports automated assignments and send taps around a mute step', async ({ page }) => {
	const { project, file } = await sendAutomationArchive();
	await disableNativeSavePicker(page);
	await installTracktionListeningCapture(page);
	await observeTracktionRenders(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	const track = editor.locator('[data-track-row][data-track-id="voice"]');
	await chooseTrackMenuAction(page, editor, track, 'Add automation');
	const parameter = track.getByRole('combobox', { name: 'Automation parameter' });
	await parameter.selectOption({ label: 'Send to Pre' });
	await expect(track.locator('[data-automation-point-id]')).toHaveCount(2);
	await parameter.selectOption({ label: 'Send to Post' });
	await expect(track.locator('[data-automation-point-id]')).toHaveCount(2);
	await parameter.selectOption({ label: 'Assignment to Master' });
	await expect(track.locator('[data-automation-point-id]')).toHaveCount(2);
	await parameter.selectOption({ label: 'Mute' });
	await expect(track.locator('[data-automation-point-id]')).toHaveCount(3);
	const output = await exportSamples(page, editor);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: 96_000 }]);
	const frames = [1_235, 15_816, 22_797, 22_798, 35_413, 42_012, 42_013, 47_999, 48_000, 66_013, 66_014, 70_016, 70_017];
	const expected = frames.map(frame => {
		const pre = 1.2 - .8 * Math.min(frame / 64_000, 1);
		const post = frame < 22_798 ? .6 : 3.5;
		const assignment = .1 + .9 * Math.min(frame / 78_900, 1);
		const masterOutput = .4 + .4 * Math.min(frame / 91_000, 1);
		const fader = frame >= 42_013 && frame < 48_000 ? 0 : .5;
		return frame >= 66_014 && frame < 70_017 ? 0 : .25 * (pre + fader * (.8 * post + assignment)) * masterOutput;
	});
	for (const [index, frame] of frames.entries()) expect(output[frame]).toBeCloseTo(expected[index], 5);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0)).toBeGreaterThan(frames.at(-1));
	const played = await page.evaluate(frames => frames.map(frame => globalThis.__tracktionListening.streams[0][frame]), frames);
	for (const [index, value] of played.entries()) expect(value).toBeCloseTo(expected[index], 5);
});

async function sendAutomationArchive() {
	const source = createAudioSource({ id: 'tone', sampleRate: 48_000, frameCount: 96_000, channelCount: 2 });
	const base = createSoundscaperProject({ id: 'automated-sends', sources: [source],
		tracks: [createAudioTrack({ id: 'voice', name: 'Voice', gain: .5, mute: true, clipIds: ['clip'] })],
		clips: [createAudioClip({ id: 'clip', sourceId: source.id, durationFrames: source.frameCount, sourceDurationFrames: source.frameCount })] });
	const voice = { kind: 'track', id: 'voice' };
	const sends = ['Pre', 'Post'].map(name => ({ id: name.toLowerCase(), name, color: '#405060', gain: 1, pan: 0, mute: false, solo: false,
		collapsed: false, effectsActive: true, effects: [], channelCount: 2 }));
	const project = createSoundscaperProject({ ...base, master: { ...base.master, mute: true },
		mixer: { ...base.mixer, sends, edges: [
			...base.mixer.edges.map(edge => edge.source.kind === 'track' ? { ...edge, id: 'voice-master', level: 0 } : { ...edge, id: 'master-out' }),
			...sends.flatMap(({ id }) => {
				const bus = { kind: 'mixer-node', id };
				return [{ id: `send-${id}`, kind: 'send', source: voice, destination: bus, position: `${id}-fader`, level: 0, enabled: true, channelMap: [0, 1] },
					{ id: `${id}-master`, kind: 'assignment', source: bus, destination: { kind: 'master' },
					position: 'post-fader', level: id === 'post' ? .8 : 1, enabled: true, channelMap: [0, 1] }];
			}),
		] },
		automationLanes: [levelLane('send-pre', 64_000, 1.2, .4, 'linear'), levelLane('send-post', 22_798, .6, 3.5, 'hold'),
			levelLane('voice-master', 78_900, .1, 1, 'linear'), levelLane('master-out', 91_000, .4, .8, 'linear'),
			muteLane('mute', voice, 42_013, 48_000), muteLane('mute-master', { kind: 'master' }, 66_014, 70_017)],
	});
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: crypto.randomUUID() });
	try {
		const writer = await store.beginSourceWrite(source.storageKey, source);
		for (let frame = 0; frame < source.frameCount; frame += source.chunkFrames) {
			const length = Math.min(source.chunkFrames, source.frameCount - frame);
			await writer.write([new Float32Array(length).fill(.25), new Float32Array(length).fill(-.125)]);
		}
		await writer.commit();
		const { blob } = await exportScapeProject(project, store);
		expect(blob).toBeTruthy();
		return { project, file: { name: 'Send automation.sscape', mimeType: 'application/zip', buffer: Buffer.from(await blob.arrayBuffer()) } };
	} finally { await store.close(); }
}

function levelLane(id, frame, first, last, kind) {
	return { id, address: { kind: 'edge', edgeId: id, parameterId: 'level' }, timebase: 'absolute-samples',
		points: [{ id: 'start', position: 0, value: first }, { id: 'end', position: frame, value: last }], segments: [{ kind }] };
}

function muteLane(id, strip, close, reopen) {
	return { id, address: { kind: 'strip', strip, parameterId: 'mute' }, timebase: 'absolute-samples',
		points: [{ id: 'open', position: 0, value: 0 }, { id: 'closed', position: close, value: 1 }, { id: 'reopen', position: reopen, value: 0 }],
		segments: [{ kind: 'hold' }, { kind: 'hold' }] };
}
