/* SPDX-License-Identifier: AGPL-3.0-only */

import { createHash } from 'node:crypto';
import { createVideoSource } from '../../src/common/editor/project-media-factory.ts';
import { createFramescaperProject } from '../../src/framescaper/editor-project.ts';
import { createFramescaperProjectStore } from '../../src/framescaper/editor-project-store.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../../src/framescaper/editor-project-runtime-profile.ts';
import { createFramescaperScapeNativeRuntime } from '../../src/framescaper/editor-scape-native.ts';
import { importVideoCaptionTrackV1 } from '../../src/common/editor/video-caption-track-v27.ts';
import { strFromU8, unzipSync } from 'fflate';
import { createDeterministicAvFixture, createDeterministicSilentVideoFixture } from './fixtures/deterministic-av-media.js';
import { seekFramescaperTimecode } from './helpers/framescaper-standard-timecode.js';
import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseExportProjectFileAction, chooseFileAction, chooseNestedCommandAction, closeWorkspacePanel,
	collectClientErrors, disableNativeSavePicker, downloadBytes, importFiles, waitForProjectActivation } from './audio-editor-test-helpers.js';

test('Project properties preserves an ordinary nested placement when its shared sequence frame rate changes', async ({ page }) => {
	const errors = collectClientErrors(page);
	const editor = await bootEditor(page, '/framescaper/embed/en/');
	await chooseNestedCommandAction(page, editor, 'Tracks', ['Nested sequences', 'Create shared sequence']);
	const properties = async () => {
		await chooseNestedCommandAction(page, editor, 'File', ['Project management', 'Project properties']);
		const panel = editor.locator('[data-workspace-panel="metadata"]');
		await panel.getByRole('tab', { name: 'Sequence timing', exact: true }).click();
		await panel.getByRole('combobox', { name: 'Sequence timing', exact: true }).selectOption('shared-sequence-1');
		return panel;
	};
	let panel = await properties();
	await panel.getByRole('combobox', { name: 'Frame rate', exact: true }).selectOption('25/1');
	await expect(panel.getByRole('combobox', { name: 'Frame rate', exact: true })).toHaveAttribute('data-sequence-rate', '25/1');
	await closeWorkspacePanel(editor, 'metadata');
	const add = await nestedDialog(page, editor, 'Add nested placement');
	await submitNestedDialog(add, 'Add nested placement');
	await expect(editor.locator('[data-status]')).toHaveAttribute('data-state', 'success');
	panel = await properties();
	const name = panel.getByRole('textbox', { name: 'Sequence name', exact: true });
	await name.fill('Nested timing review');
	await name.press('Tab');
	await expect(panel.getByRole('combobox', { name: 'Sequence timing', exact: true }).locator('option:checked'))
		.toHaveText('Nested timing review');
	await expect(panel.getByRole('option', { name: '29.97', exact: true })).toHaveAttribute('disabled', '');
	await panel.getByRole('combobox', { name: 'Frame rate', exact: true }).selectOption('30/1');
	await expect(panel.getByRole('combobox', { name: 'Frame rate', exact: true })).toHaveAttribute('data-sequence-rate', '30/1');
	await closeWorkspacePanel(editor, 'metadata');
	const move = await nestedDialog(page, editor, 'Move nested sequence');
	await move.getByRole('spinbutton', { name: 'Parent start frame' }).fill('30');
	await submitNestedDialog(move, 'Move nested sequence');
	await expect(editor.locator('[data-status]')).toHaveAttribute('data-state', 'success');
	await submitNestedDialog(await nestedDialog(page, editor, 'Remove nested sequence'), 'Remove nested sequence');
	await submitNestedDialog(await nestedDialog(page, editor, 'Delete shared sequence'), 'Delete shared sequence');
	await expect(editor.locator('[data-status]')).toHaveAttribute('data-state', 'success');
	expect(errors).toEqual([]);
});

test('nested placement starts at the playhead with the selected source and disclosed duration', async ({ page }) => {
	await disableNativeSavePicker(page);
	const editor = await bootEditor(page, '/framescaper/embed/en/');
	await importFiles(editor, [createDeterministicSilentVideoFixture('Programme.webm')]);
	await expect(editor).toHaveAttribute('data-clip-count', '1');
	for (let index = 0; index < 2; index += 1) {
		await chooseNestedCommandAction(page, editor, 'Tracks', ['Nested sequences', 'Create shared sequence']);
	}
	await chooseNestedCommandAction(page, editor, 'File', ['Project management', 'Project properties']);
	const properties = editor.locator('[data-workspace-panel="metadata"]');
	await properties.getByRole('tab', { name: 'Sequence timing', exact: true }).click();
	await properties.getByRole('combobox', { name: 'Sequence timing', exact: true }).selectOption('shared-sequence-2');
	const rate = properties.getByRole('combobox', { name: 'Frame rate', exact: true });
	await rate.selectOption('custom');
	const customRate = properties.getByRole('textbox', { name: 'Custom frame rate', exact: true });
	await customRate.fill('120');
	await customRate.press('Enter');
	await expect(rate).toHaveAttribute('data-sequence-rate', '120/1');
	await rate.selectOption('60/1');
	await rate.selectOption('custom');
	await customRate.fill('120/1');
	await customRate.press('Enter');
	await expect(rate).toHaveAttribute('data-sequence-rate', '120/1');
	await rate.selectOption('30000/1001');
	await expect(rate).toHaveAttribute('data-sequence-rate', '30000/1001');
	await closeWorkspacePanel(editor, 'metadata');

	await seekFramescaperTimecode(page, editor, '00:00:01:00');
	const add = await nestedDialog(page, editor, 'Add nested placement');
	await expect(add.getByRole('button', { name: 'Add nested placement', exact: true })).toBeDisabled();
	await add.getByRole('combobox', { name: 'Source sequence' }).selectOption({ label: 'Shared sequence 2' });
	await expect(add.getByRole('spinbutton', { name: 'Parent start frame' })).toHaveValue('30');
	await expect(add.getByRole('status')).toContainText('1001 frames');
	await submitNestedDialog(add, 'Add nested placement');
	const saved = await downloadProject(page, editor);
	expect(saved.subsequences).toMatchObject([{
		sourceSequenceId: 'shared-sequence-2', sequenceStartFrame: 30, sequenceFrameCount: 1001, sourceFrameCount: 1000,
	}]);
	const move = await nestedDialog(page, editor, 'Move nested sequence');
	await expect(move.getByRole('spinbutton', { name: 'Parent start frame' })).toHaveValue('30');
	await move.getByRole('spinbutton', { name: 'Parent start frame' }).fill('60');
	await submitNestedDialog(move, 'Move nested sequence');
	expect((await downloadProject(page, editor)).subsequences[0]).toMatchObject({
		id: saved.subsequences[0].id, sequenceStartFrame: 60, sequenceFrameCount: 1001,
	});
});

test('caption-only sequences stay out of the empty sequence deletion chooser', async ({ page }) => {
	await disableNativeSavePicker(page);
	const editor = await bootEditor(page, '/framescaper/embed/en/');
	const captions = importVideoCaptionTrackV1('WEBVTT\n\n00:00:00.100 --> 00:00:01.000\nDialogue\n', {
		format: 'webvtt', sampleRate: 48_000, trackId: 'dialogue', trackName: 'Dialogue', sequenceId: 'child', language: 'en',
	}).track;
	const project = createFramescaperProject(PROFILE, {
		id: 'nested-caption-custody', primarySequenceId: 'main', finishing: { captionTracks: [captions] },
		sequences: [{ id: 'main', name: 'Programme', trackIds: [] }, { id: 'child', name: 'Caption cut', trackIds: [] },
			{ id: 'unused', name: 'Unused cut', trackIds: [] }, { id: 'empty', name: 'Empty cut', trackIds: [] }],
	});
	await openProject(page, editor, project);
	const deletion = await nestedDialog(page, editor, 'Delete shared sequence');
	await expect(deletion.getByRole('option', { name: 'Caption cut', exact: true })).toHaveCount(0);
	await expect(deletion.getByRole('button', { name: 'Delete shared sequence', exact: true })).toBeDisabled();
	await deletion.getByRole('combobox', { name: 'Source sequence' }).selectOption({ label: 'Empty cut' });
	await submitNestedDialog(deletion, 'Delete shared sequence');
	const saved = await downloadProject(page, editor);
	expect(saved.sequences.map(({ id }) => id)).toEqual(['main', 'child', 'unused']);
	expect(saved.videoCaptionTracks).toMatchObject([{ id: 'dialogue', sequenceId: 'child' }]);
});

test('the German editor authors a German shared sequence name', async ({ page }) => {
	const editor = await bootEditor(page, '/framescaper/embed/de/');
	await chooseNestedCommandAction(page, editor, 'Spuren', ['Verschachtelte Sequenzen', 'Gemeinsame Sequenz erstellen']);
	await chooseNestedCommandAction(page, editor, 'Datei', ['Projektverwaltung', 'Metadaten']);
	const properties = editor.locator('[data-workspace-panel="metadata"]');
	await properties.getByRole('tab', { name: 'Sequenz-Timing', exact: true }).click();
	await expect(properties.getByRole('option', { name: 'Gemeinsame Sequenz 1', exact: true })).toHaveCount(1);
});

test('a nested timeline placement seeks to its own start and Match frame opens the original frame', async ({ page }) => {
	const editor = await bootEditor(page, '/framescaper/embed/en/', { showProjectBin: true });
	const file = createDeterministicAvFixture('Documented source.webm');
	const source = createVideoSource({
		id: 'nested-camera', storageKey: 'nested-camera', name: file.name, mimeType: file.mimeType,
		contentSha256: createHash('sha256').update(file.buffer).digest('hex'), frameRate: { num: 15, den: 1 },
		sampleRate: 48_000, sourceFrameCount: 32, sampleFrameCount: 102_400, width: 96, height: 54,
	});
	const picture = { id: 'video', kind: 'video', title: 'Source shot', sourceId: source.id, sequenceId: 'child',
		sequenceStartFrame: 0, sequenceFrameCount: 30, sourceInFrame: 0, sourceFrameCount: 15, retimeMap: null };
	const project = createFramescaperProject(PROFILE, {
		id: 'nested-source-match', primarySequenceId: 'main', sources: [source], clips: [picture],
		tracks: [{ id: 'pictures', type: 'video', clipIds: [picture.id] }],
		projectBin: { clips: [{ ...picture, id: 'bin-camera', binItemId: 'item-camera' }] },
		sequences: [{ id: 'main', name: 'Programme', rate: { num: 30, den: 1 }, trackIds: [] },
			{ id: 'child', name: 'Child shot', rate: { num: 30, den: 1 }, trackIds: ['pictures'] }],
		subsequences: [{ id: 'nested', sequenceId: 'main', sourceSequenceId: 'child',
			sequenceStartFrame: 30, sequenceFrameCount: 30, sourceInFrame: 0, sourceFrameCount: 30 }],
	});
	await openProject(page, editor, project, { file, source });
	const placement = editor.getByRole('button', { name: 'Child shot in Programme, frames 30–59', exact: true });
	await placement.click();
	await expect(placement).toHaveAttribute('aria-pressed', 'true');
	await expect(editor.locator('[data-sequence-timecode]')).toHaveAttribute('data-sequence-timecode', '00:00:01:00');
	await editor.getByRole('button', { name: 'Open in source monitor: Source shot', exact: true }).click();
	await seekFramescaperTimecode(page, editor, '00:00:01:10');
	await expect(editor.locator('[data-video-preview]')).toHaveAttribute('data-renderable-clip-count', '1');
	const monitor = editor.locator('[data-source-monitor]');
	await monitor.getByRole('button', { name: 'Match frame', exact: true }).click();
	await expect(page.locator('[data-editor-toast="workspace-error"], [data-editor-toast="workspace-status-error"]')).toHaveCount(0);
	await expect(monitor).toHaveAttribute('data-source-monitor-frame', '5');
});

async function nestedDialog(page, editor, name) {
	await chooseNestedCommandAction(page, editor, 'Tracks', ['Nested sequences', name]);
	return editor.getByRole('dialog', { name, exact: true });
}

async function submitNestedDialog(dialog, name) {
	await dialog.getByRole('button', { name, exact: true }).click();
	await expect(dialog).toHaveCount(0);
}

async function openProject(page, editor, project, media = null) {
	const store = createFramescaperProjectStore(PROFILE, { indexedDB: null, preferOpfs: false });
	let blob;
	try {
		if (media) {
			const { file, source } = media;
			await store.writeMediaAsset(source.storageKey, new Blob([file.buffer], { type: file.mimeType }),
				{ name: file.name, mimeType: file.mimeType });
		}
		blob = (await createFramescaperScapeNativeRuntime(PROFILE).exportScapeProject(project, store)).blob;
	} finally { await store.close(); }
	const chooser = page.waitForEvent('filechooser');
	await chooseFileAction(page, editor, 'Open');
	await (await chooser).setFiles({ name: `${project.id}.fscape`, mimeType: 'application/zip',
		buffer: Buffer.from(await blob.arrayBuffer()) });
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
}

async function downloadProject(page, editor) {
	const pending = page.waitForEvent('download');
	await chooseExportProjectFileAction(page, editor);
	return JSON.parse(strFromU8(unzipSync(await downloadBytes(await pending))['project.json']));
}
