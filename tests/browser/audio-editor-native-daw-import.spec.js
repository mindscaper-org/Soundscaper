/* SPDX-License-Identifier: AGPL-3.0-only */

import { BlobReader, BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js/index-native.js';
import { expect, test } from './audio-editor-test-fixtures.js';
import { selectMidiOption } from './audio-editor-midi-controls.js';
import { bootEditor, chooseCommandAction, chooseFileAction, chooseNestedCommandAction, clickClipInterior, clipByName, disableNativeSavePicker, downloadBytes, fileDataTransfer, importFiles, openEffectsForTrack, waitForEditor, waitForProjectActivation } from './audio-editor-test-helpers.js';
import { chooseTrackMenuAction } from './helpers/track-menu.js';
import { ardourSession, soundcraftSession } from '../helpers/native-daw-import-fixtures.ts';
import { hindenburgSession } from '../helpers/hindenburg-import-fixture.ts';
import { encodeWav } from '../../src/common/editor/wav.js';
import { ardourMidiBytes, ardourMidiSession, soundcraftMidiSession } from '../helpers/project-midi-import-fixtures.ts';
import { persistedProject } from './helpers/complex-editing-workflows.js';
import { readMidiClip } from '../../src/common/editor/midi-model.ts';
import { soundcraftNestedFolderSession } from '../helpers/soundcraft-folder-import-fixture.ts';

test('File Import and reload retain Ardour bypassed controls and inactive routes', async ({ page }) => {
	let editor = await bootEditor(page, '/embed/en/', { defaultWorkspace: true });
	const xml = ardourSession(true).replace('default-type="audio" audio-playlist', 'active="0" default-type="audio" audio-playlist')
		.replace('<Processor type="amp">', '<Processor type="amp" active="0">')
		.replace('</Pannable>', '</Pannable><Processor type="main-outs"><PannerShell bypassed="1"/></Processor><Automation><AutomationList automation-id="mute" state="Play"><events>0 0\n48000 1</events></AutomationList></Automation>');
	await importFiles(editor, [{ name: 'Bypassed.ardour', mimeType: 'application/xml', buffer: Buffer.from(xml) },
		{ name: 'voice.wav', mimeType: 'audio/wav', buffer: Buffer.from(encodeWav([new Float32Array(48000).fill(.25)], { sampleRate: 48000, float: true })) }]);
	await expect(editor).toHaveAttribute('data-clip-count', '1');
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	const id = await editor.getAttribute('data-project-id');
	await page.reload(); editor = await waitForEditor(page);
	await expect(editor).toHaveAttribute('data-project-id', id);
	const project = await persistedProject(page, id);
	expect(project.tracks[0].gain).toBe(1);
	expect(project.tracks[0].pan).toBe(0);
	expect(project.tracks[0].mute).toBe(true);
	expect(project.automationLanes).toHaveLength(0);
});

test('File Import opens nested SoundCraft folders and retains the parent fader route after reload', async ({ page }) => {
	let editor = await bootEditor(page, '/embed/en/', { defaultWorkspace: true });
	const session = soundcraftNestedFolderSession();
	await importFiles(editor, [
		{ name: 'Folders.scraft', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(session)) },
		{ name: 'voice.wav', mimeType: 'audio/wav', buffer: Buffer.from(encodeWav([new Float32Array(48000).fill(.25)], { sampleRate: 48000, float: true })) },
	]);
	await expect(editor).toHaveAttribute('data-clip-count', '2');
	await expect(editor.getByRole('treeitem', { name: 'Folder Parent, level 1', exact: true })).toBeVisible();
	await expect(editor.getByRole('treeitem', { name: 'Folder Child, level 2', exact: true })).toBeVisible();
	const id = await editor.getAttribute('data-project-id');
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	await page.reload();
	editor = await waitForEditor(page);
	await expect(editor).toHaveAttribute('data-project-id', id);
	const project = await persistedProject(page, id);
	const parent = project.mixer.groups.find(bus => bus.name === 'Parent');
	const child = project.mixer.groups.find(bus => bus.name === 'Child');
	const edge = project.mixer.edges.find(edge => edge.kind === 'assignment' && edge.source.kind === 'mixer-node' && edge.source.id === child.id);
	expect(edge.destination).toEqual({ kind: 'mixer-node', id: parent.id });
});

test('File Import retains a shared Ardour stereo strip instead of automating both channel pans', async ({ page }) => {
	let editor = await bootEditor(page, '/embed/en/', { defaultWorkspace: true });
	const xml = ardourSession().replace('</Sources>', '<Source id="11" name="voice-R.wav" type="audio" channel="0"/></Sources>')
		.replace('source-0="10" channels="1"', 'source-0="10" source-1="11" channels="2"')
		.replace('</Pannable>', '<Automation><AutomationList automation-id="pan-azimuth" state="Play"><events>0 .25\n48000 .75</events></AutomationList></Automation></Pannable>');
	const wav = Buffer.from(encodeWav([new Float32Array(48000).fill(.25)], { sampleRate: 48000, float: true }));
	await importFiles(editor, [{ name: 'Stereo.ardour', mimeType: 'application/xml', buffer: Buffer.from(xml) },
		...['voice.wav', 'voice-R.wav'].map(name => ({ name, mimeType: 'audio/wav', buffer: wav }))]);
	await expect(editor).toHaveAttribute('data-clip-count', '2');
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	const id = await editor.getAttribute('data-project-id');
	await page.reload(); editor = await waitForEditor(page);
	await expect(editor).toHaveAttribute('data-project-id', id);
	const project = await persistedProject(page, id), bus = project.mixer.groups.find(bus => bus.name === 'Dialogue');
	expect(bus.gain).toBe(.5); expect(bus.pan).toBe(-.5);
	expect(project.tracks.map(track => track.pan)).toEqual([-1, 1]);
	expect(project.automationLanes).toHaveLength(1);
	expect(project.automationLanes[0].address.strip).toEqual({ kind: 'mixer-node', id: bus.id });
});

test('File Import opens Ardour and SoundCraft audio sessions and File Open restores a SoundCraft bundle', async ({ page }) => {
	await disableNativeSavePicker(page);
	const editor = await bootEditor(page, '/embed/en/', { defaultWorkspace: true });
	const wav = Buffer.from(encodeWav([new Float32Array(48000).fill(.25)], { sampleRate: 48000, float: true }));
	for (const [name, mimeType, text] of [['voice.ardour', 'application/xml', ardourSession(true)],
		['voice.scraft', 'application/json', JSON.stringify(soundcraftSession())]]) {
		await importFiles(editor, [{ name, mimeType, buffer: Buffer.from(text) }, { name: 'voice.wav', mimeType: 'audio/wav', buffer: wav }]);
		await expect(editor).toHaveAttribute('data-clip-count', '1');
		await expect(editor.getByRole('group', { name: /^Phrase clip,/u })).toHaveCount(1);
		const exporting = page.waitForEvent('download');
		await chooseNestedCommandAction(page, editor, 'File', ['Export other', 'Export OpenTimelineIO']);
		const download = await exporting;
		const otio = JSON.parse(Buffer.from(await downloadBytes(download)).toString('utf8'));
		const children = otio.tracks.children[0].children;
		expect(children[0].source_range.duration.value / children[0].source_range.duration.rate).toBe(.5);
		expect(children[1].source_range.start_time.value / children[1].source_range.start_time.rate).toBe(.25);
		expect(children[1].source_range.duration.value / children[1].source_range.duration.rate).toBe(.5);
		await download.delete();
	}
	const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
	await writer.add('voice.scraft', new TextReader(JSON.stringify(soundcraftSession())));
	await writer.add('Audio Files/voice.wav', new BlobReader(new Blob([wav])));
	const bundle = Buffer.from(await (await writer.close()).arrayBuffer());
	const previous = await editor.getAttribute('data-project-id');
	const choosing = page.waitForEvent('filechooser');
	await chooseFileAction(page, editor, 'Open');
	await (await choosing).setFiles({ name: 'voice.scraftz', mimeType: 'application/zip', buffer: bundle });
	await expect(editor).not.toHaveAttribute('data-project-id', previous);
	await expect(editor).toHaveAttribute('data-clip-count', '1');
	await expect(editor.getByRole('group', { name: /^Phrase clip,/u })).toHaveCount(1);
});

test('File Import makes Ardour and SoundCraft MIDI editable through Window Piano roll and retains edits after reload', async ({ page }) => {
	let editor = await bootEditor(page, '/embed/en/', { defaultWorkspace: true });
	const session = soundcraftMidiSession();
	for (const files of [
		[{ name: 'notes.ardour', mimeType: 'application/xml', buffer: Buffer.from(ardourMidiSession()) },
			{ name: 'keys.mid', mimeType: 'audio/midi', buffer: Buffer.from(ardourMidiBytes()) }],
		[{ name: 'notes.scraft', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ...session, tracks: [session.tracks[1]] })) }],
	]) {
		const previousId = await editor.getAttribute('data-project-id');
		await importFiles(editor, files);
		await expect(editor).not.toHaveAttribute('data-project-id', previousId);
		await waitForProjectActivation(editor);
		await expect(editor).toHaveAttribute('data-clip-count', '1');
		await clickClipInterior(page, clipByName(editor, 'MIDI phrase'));
		const noteEditor = editor.getByRole('group', { name: 'Note editor', exact: true });
		if (!await noteEditor.isVisible()) await chooseNestedCommandAction(page, editor, 'Window', ['Piano roll (beta)']);
		await selectMidiOption(page, noteEditor.getByRole('combobox', { name: 'Selected note', exact: true }), 1);
		await expect(noteEditor.getByRole('spinbutton', { name: 'Pitch (MIDI number)', exact: true })).toHaveValue('64');
		await noteEditor.getByRole('spinbutton', { name: 'Pitch (MIDI number)', exact: true }).fill('67');
		await noteEditor.getByRole('spinbutton', { name: 'Pitch (MIDI number)', exact: true }).press('Tab');
		const projectId = await editor.getAttribute('data-project-id');
		await expect.poll(async () => (await persistedProject(page, projectId)).clips.flatMap(clip => readMidiClip(clip)?.notes ?? [])[0]?.pitch).toBe(67);
		await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
		await page.reload({ waitUntil: 'domcontentloaded' });
		editor = await waitForEditor(page);
		await waitForProjectActivation(editor);
		await clickClipInterior(page, clipByName(editor, 'MIDI phrase'));
		const restored = editor.getByRole('group', { name: 'Note editor', exact: true });
		if (!await restored.isVisible()) await chooseNestedCommandAction(page, editor, 'Window', ['Piano roll (beta)']);
		await selectMidiOption(page, restored.getByRole('combobox', { name: 'Selected note', exact: true }), 1);
		await expect(restored.getByRole('spinbutton', { name: 'Pitch (MIDI number)', exact: true })).toHaveValue('67');
	}
});

test('imported automation remains editable and foreign realtime effect state survives reload', async ({ page }) => {
	let editor = await bootEditor(page, '/embed/en/', { defaultWorkspace: true, showProjectBin: false });
	const original = soundcraftSession();
	const session = { ...original, tracks: original.tracks.map(track => ({ ...track, mixer: { ...track.mixer,
		inserts: [{ plugin: 'clap:org.example.echo', params: { mix: .3 }, state: 'AQID', active: true, bypass: false }] },
		automation: [{ param: 'Volume', enabled: true, points: [{ at: 0, value: -12 }, { at: 48000, value: -6 }] },
			{ param: 'Mute', enabled: true, points: [{ at: 0, value: 0 }, { at: 48000, value: 1 }] }],
	})) };
	const previousId = await editor.getAttribute('data-project-id');
	await importFiles(editor, [{ name: 'Mix.scraft', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(session)) },
		{ name: 'voice.wav', mimeType: 'audio/wav', buffer: Buffer.from(encodeWav([new Float32Array(48000).fill(.25)], { sampleRate: 48000, float: true })) }]);
	await expect(editor).not.toHaveAttribute('data-project-id', previousId); await waitForProjectActivation(editor);
	const projectId = await editor.getAttribute('data-project-id');
	await expect.poll(async () => (await persistedProject(page, projectId)).automationLanes.length).toBe(2);
	const panel = await openEffectsForTrack(editor, 0);
	await expect(panel.getByRole('group', { name: /^Missing:/u })).toBeVisible();
	const row = clipByName(editor, 'Phrase').locator('xpath=ancestor::div[@data-track-row]');
	await chooseTrackMenuAction(page, editor, row, 'Add automation');
	const controls = row.locator('[data-track-automation-controls]'); await expect(controls).toBeVisible();
	const gainHit = row.locator('[data-automation-insert-point]').first();
	await gainHit.evaluate(element => { const bounds = element.getBoundingClientRect(); element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: bounds.left + bounds.width * .25, clientY: bounds.top + bounds.height * .5 })); });
	await editor.getByRole('menu', { name: 'Automation curve', exact: true }).getByRole('menuitemradio', { name: 'Hold', exact: true }).click();
	await expect.poll(async () => (await persistedProject(page, projectId)).automationLanes.find(lane => lane.address.parameterId === 'gain').segments.some(segment => segment.kind === 'hold')).toBe(true);
	await page.reload({ waitUntil: 'domcontentloaded' }); editor = await waitForEditor(page); await waitForProjectActivation(editor);
	const restored = await persistedProject(page, projectId);
	expect(restored.automationLanes).toHaveLength(2);
	expect(restored.automationLanes.find(lane => lane.address.parameterId === 'mute').segments.every(segment => segment.kind === 'hold')).toBe(true);
	expect(JSON.stringify(restored.tracks[0].effects[0])).toContain('AQID');
	await expect((await openEffectsForTrack(editor, 0)).getByRole('group', { name: /^Missing:/u })).toBeVisible();
});

for (const [product, path] of [['Soundscaper', '/embed/en/'], ['Framescaper', '/framescaper/embed/en/']]) {
	test(`${product}: Hindenburg Import binds media, Save retains trims, Open keeps offline cuts, and drop binds companions`, async ({ page }) => {
		await disableNativeSavePicker(page);
		let editor = await bootEditor(page, path, { defaultWorkspace: true });
		const session = { name: 'Podcast.NHSX', mimeType: 'application/xml', buffer: Buffer.from(hindenburgSession()) };
		const media = { name: 'voice.wav', mimeType: 'audio/wav', buffer: Buffer.from(encodeWav([new Float32Array(48000).fill(.25)], { sampleRate: 48000, float: true })) };
		await importFiles(editor, [session, media]);
		await expect(editor.getByRole('group', { name: /^Phrase clip,/u })).toHaveCount(1);
		await expect(editor).toHaveAttribute('data-clip-count', '1');
		await chooseCommandAction(page, editor, 'File', 'Delivery Report');
		let report = page.getByRole('dialog', { name: 'Delivery Report', exact: true });
		await expect(report.getByText(/Hindenburg stereo balance and pan law/u)).toBeVisible();
		await report.getByRole('button', { name: 'Close', exact: true }).last().click();
		await chooseFileAction(page, editor, 'Save project');
		await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
		await page.reload();
		editor = await waitForEditor(page);
		await expect(editor).toHaveAttribute('data-clip-count', '1');
		const exporting = page.waitForEvent('download');
		await chooseNestedCommandAction(page, editor, 'File', ['Export other', 'Export OpenTimelineIO']);
		const download = await exporting;
		const children = JSON.parse(Buffer.from(await downloadBytes(download)).toString('utf8')).tracks.children[0].children;
		expect(children[0].source_range.duration.value / children[0].source_range.duration.rate).toBe(.5);
		expect(children[1].source_range.start_time.value / children[1].source_range.start_time.rate).toBe(.25);
		expect(children[1].source_range.duration.value / children[1].source_range.duration.rate).toBe(.5);
		await download.delete();
		let previous = await editor.getAttribute('data-project-id');
		const choosing = page.waitForEvent('filechooser');
		await chooseFileAction(page, editor, 'Open');
		await (await choosing).setFiles(session);
		await expect(editor).not.toHaveAttribute('data-project-id', previous);
		await expect(editor.getByRole('group', { name: /^Phrase clip,/u })).toHaveCount(1);
		await chooseCommandAction(page, editor, 'File', 'Delivery Report');
		report = page.getByRole('dialog', { name: 'Delivery Report', exact: true });
		await expect(report.getByText(/Referenced media is unavailable/u)).toBeVisible();
		await report.getByRole('button', { name: 'Close', exact: true }).last().click();
		previous = await editor.getAttribute('data-project-id');
		const transfer = await fileDataTransfer(page, [session, media]);
		const timeline = editor.getByRole('region', { name: 'Timeline', exact: true }).getByRole('region', { name: 'Timeline', exact: true });
		await timeline.dispatchEvent('dragover', { dataTransfer: transfer });
		await timeline.dispatchEvent('drop', { dataTransfer: transfer });
		await transfer.dispose();
		await expect(editor).not.toHaveAttribute('data-project-id', previous);
		await expect(editor).toHaveAttribute('data-clip-count', '1');
		await expect(editor.getByRole('group', { name: /^Phrase clip,/u })).toHaveCount(1);
	});
}
