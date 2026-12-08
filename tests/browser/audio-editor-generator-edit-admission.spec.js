/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseCommandAction, commitInput } from './audio-editor-test-helpers.js';
import { persistedProject } from './helpers/complex-editing-workflows.js';
import { createAudioClip, createAudioSource, createAudioTrack } from '../../src/common/editor/project-media-factory.ts';
import { exportScapeProject } from '../../src/common/editor/scape-project.js';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../../src/soundscaper/editor-project-store.ts';

const RATE = 48000;

async function editingArchive({ locked = false, spectral = false } = {}) {
	const source = createAudioSource({ id: 'media', storageKey: 'media', name: 'Original narration',
		sampleRate: RATE, frameCount: RATE, channelCount: 1 });
	const clips = ['First clip', 'Untouched clip', 'Last clip'].map((title, index) => createAudioClip({
		id: `clip-${index}`, title, sourceId: source.id, timelineStartFrame: index * RATE,
		durationFrames: RATE, sourceStartFrame: 0, sourceDurationFrames: RATE,
	}));
	const tracks = [createAudioTrack({ id: 'narration', name: 'Script', clipIds: locked ? [] : clips.map(clip => clip.id), locked })];
	if (locked) tracks.push(createAudioTrack({ id: 'music', name: 'Bed', clipIds: clips.map(clip => clip.id) }));
	const project = createSoundscaperProject({ id: locked ? 'generator-locked-empty' : spectral ? 'generator-spectral' : 'generator-disjoint',
		sampleRate: RATE, sources: [source], clips, tracks,
		selection: spectral
			? { startFrame: 0, endFrame: RATE, trackIds: ['narration'], clipIds: [], frequencyRange: { minimumFrequency: 100, maximumFrequency: 200 } }
			: { startFrame: 0, endFrame: 0, trackIds: [], clipIds: locked ? [] : ['clip-0', 'clip-2'] } });
	const store = createSoundscaperEphemeralProjectStore();
	try {
		const writer = await store.beginSourceWrite(source.storageKey, source);
		await writer.write([Float32Array.from({ length: RATE }, (_, frame) => .2 * Math.sin(frame / 10))]);
		await writer.commit();
		const blob = (await exportScapeProject(project, store)).blob;
		return { project, file: { name: 'Generation target.sscape', mimeType: 'application/zip', buffer: Buffer.from(await blob.arrayBuffer()) } };
	} finally { await store.close(); }
}


for (const [name, options, feedback] of [
	['separately selected clips', {}, /continuous time range/u],
	['a frequency selection', { spectral: true }, /frequency selection/u],
	['an empty locked destination', { locked: true }, /unlock the destination/iu],
]) {
	test(`Tone guards ${name} before generation`, async ({ page }) => {
		const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
		const { project, file } = await editingArchive(options);
		await editor.locator('[data-aup4-input]').setInputFiles(file);
		await expect(editor).toHaveAttribute('data-project-id', project.id);
		if (options.locked) {
			const row = editor.locator('[data-track-row]').filter({ hasText: 'Script' });
			await row.locator('.track-control-panel__track-name-text').click();
			await expect(row.locator('[data-track-lane]')).toHaveAttribute('data-selected', 'true');
		}
		await chooseCommandAction(page, editor, 'Generate', 'Tone');
		const dialog = page.getByRole('dialog', { name: 'Tone', exact: true });
		await expect(dialog.getByRole('button', { name: 'Generate', exact: true })).toBeDisabled();
		await expect(dialog.getByRole('alert')).toContainText(feedback);
		expect((await persistedProject(page, project.id)).clips.map(clip => clip.sourceId)).toEqual(['media', 'media', 'media']);
	});
}

test('DTMF validates the sequence before submission and preserves authored duty across one-key drafts', async ({ page }) => {
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await chooseCommandAction(page, editor, 'Generate', 'DTMF tones');
	const dialog = page.getByRole('dialog', { name: 'DTMF tones', exact: true });
	const sequence = dialog.getByRole('textbox', { name: 'DTMF sequence', exact: true });
	const duty = dialog.locator('[data-generator-field="dutyPercent"] input');
	const summary = dialog.locator('.kw-audio-editor-generator__timing-summary');
	const generate = dialog.getByRole('button', { name: 'Generate', exact: true });
	await sequence.fill('12X');
	await expect(generate).toBeDisabled();
	await expect(dialog.getByRole('alert')).toContainText(/unsupported symbol/u);
	await sequence.fill('123');
	await commitInput(duty, '25');
	await expect(summary).toContainText('25%');
	await sequence.fill('1');
	await expect(duty).toBeDisabled();
	await expect(summary).toContainText('100%');
	await expect(summary).toContainText('30 sec');
	await sequence.fill('12');
	await expect(duty).toBeEnabled();
	await expect(summary).toContainText('25%');
	await generate.click();
	await expect(dialog).toBeHidden();
});
