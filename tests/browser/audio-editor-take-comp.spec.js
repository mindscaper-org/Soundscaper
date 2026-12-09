import { expect, test } from './audio-editor-test-fixtures.js';

import {
	createAudioSource,
	createAudioTrack,
} from '../../src/common/editor/project-media-factory.ts';
import { exportScapeProject, SCAPE_MIME_TYPE } from '../../src/common/editor/scape-project.js';
import { createProjectStore } from '../../src/common/editor/storage.js';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';
import {
	assertAccessibleBasics,
	assertNoSeriousAxeViolations,
	bootEditor,
	chooseNestedCommandAction,
	clipByName,
	collectClientErrors,
	registerAudioEditorHooks,
	stubStorageEstimate,
} from './audio-editor-test-helpers.js';
import { TRACK_MENU_TRIGGER, chooseTrackMenuAction } from './helpers/track-menu.js';

const FRAME_COUNT = 12_000;
const SAMPLE_RATE = 48_000;
const PROJECT_ID = 'browser-take-comp-project';
const TRACK_ID = 'take-comp-track';

test.describe('take lane and comp workflow', () => {
	registerAudioEditorHooks();

	test('transport end and cursor loop reach the promoted part of a late take', async ({ page }) => {
		const offset = 1_600_000, activeEnd = 8_777;
		const end = offset + activeEnd;
		const editor = await bootEditor(page, '/embed/en/');
		await openTakeCompArchive(editor, createTakeCompArchive({ offset, activeEnd }));
		await expect(editor).toHaveAttribute('data-project-id', PROJECT_ID);
		const playhead = editor.getByRole('slider', { name: 'Playhead', exact: true });
		const expectPlayhead = position => expect(playhead).toHaveAttribute('aria-valuenow', String(position));
		await editor.getByRole('button', { name: 'Jump to project end', exact: true }).click();
		await expectPlayhead(end);
		await playhead.press('Shift+ArrowLeft');
		const cursor = end - 4_800;
		await expectPlayhead(cursor);
		await chooseNestedCommandAction(page, editor, 'Select', ['Loop region', 'Set loop from cursor to end']);
		await chooseNestedCommandAction(page, editor, 'Select', ['Loop region', 'Set selection to loop']);
		await chooseNestedCommandAction(page, editor, 'View', ['Skip to', 'Selection start']);
		await expectPlayhead(cursor);
		await chooseNestedCommandAction(page, editor, 'View', ['Skip to', 'Selection end']);
		await expectPlayhead(end);
	});

	test('partial-track selection commands use the playhead inside an unflattened take', async ({ page }) => {
		const editor = await bootEditor(page, '/embed/en/');
		await openTakeCompArchive(editor);
		await expect(editor).toHaveAttribute('data-project-id', PROJECT_ID);
		const track = editor.locator(`[data-track-row][data-track-id="${TRACK_ID}"]`);
		await track.locator('.track-control-panel__track-name-text').click();
		const playhead = editor.getByRole('slider', { name: 'Playhead', exact: true });
		const selectRegion = action => chooseNestedCommandAction(page, editor, 'Select', ['Region', action]);
		const skip = edge => chooseNestedCommandAction(page, editor, 'View', ['Skip to', `Selection ${edge}`]);
		const expectPlayhead = position => expect(playhead).toHaveAttribute('aria-valuenow', String(position));
		await selectRegion('Track start to end');
		await expectPlayhead(100);
		await playhead.press('Shift+ArrowRight');
		await expectPlayhead(4_900);
		await selectRegion('Track start to cursor');
		await expectPlayhead(4_900);
		await skip('start');
		await expectPlayhead(100);
		await skip('end');
		await expectPlayhead(4_900);
		await selectRegion('Cursor to track end');
		await expectPlayhead(4_900);
		await skip('start');
		await expectPlayhead(4_900);
		await skip('end');
		await expectPlayhead(10_000);
	});

	test('Soundscaper reaches every comp edit through its menu and publishes flattened PCM', async ({ browserName, page }) => {
		test.setTimeout(120_000);
		await stubStorageEstimate(page, { usage: 1024 ** 2, quota: 2 * 1024 ** 3 });
		const errors = collectClientErrors(page);
		const editor = await bootEditor(page, '/embed/en/');
		await expect(editor.locator('[data-editor-surface="take-comp"]')).toHaveCount(0);
		await installAudioResumeProbe(page);
		await openTakeCompArchive(editor);
		await expect(editor).toHaveAttribute('data-project-id', PROJECT_ID, { timeout: 20_000 });
		await expect(page.getByRole('dialog', { name: 'Project features unavailable', exact: true })).toHaveCount(0);

		const track = editor.locator(`[data-track-row][data-track-id="${TRACK_ID}"]`);
		await expect(track).toBeVisible();
		await track.locator('.track-control-panel__track-name-text').click();
		await expect(track.locator('[data-track-lane]')).toHaveAttribute('data-selected', 'true');

		let dialog = await openTakeCompDialog(page, editor);
		await expect(dialog.locator('[data-take-comp-group]')).toBeFocused();
		await expect(dialog.locator('.audio-editor-take-comp__lanes > [role="listitem"]')).toHaveCount(2);
		await expect(dialog.getByRole('button', { name: 'Select Take A', exact: true })).toHaveAttribute('aria-pressed', 'true');
		await expect(dialog.getByRole('button', { name: 'Select Take B', exact: true })).toHaveAttribute('aria-pressed', 'false');
		const firstRegion = dialog.getByRole('row', { name: /region-a take-a/iu });
		const secondRegion = dialog.getByRole('row', { name: /region-b take-b/iu });
		await expectCompRegion(firstRegion, 100, 5_000);
		await expectCompRegion(secondRegion, 5_000, 10_000);
		await assertAccessibleBasics(dialog);
		await assertNoSeriousAxeViolations(page, '[data-take-comp-dialog]');

		await dismissTakeCompDialog(page, dialog);
		// Focus returns to the control that opened the dialog, which is the track
		// overflow trigger rather than a menubar entry.
		await expect(editor.getByRole('button', { name: TRACK_MENU_TRIGGER }).first()).toBeFocused();
		await chooseTrackMenuAction(page, editor, null, 'Lock track');
		dialog = await openTakeCompDialog(page, editor);
		await expect(dialog.getByText('Take operations are unavailable while the owning track is locked.', { exact: true })).toBeVisible();
		await expect(dialog.getByRole('button', { name: 'Audition lane', exact: true }).first()).toBeDisabled();
		await expect(dialog.getByRole('button', { name: 'Flatten comp', exact: true })).toBeDisabled();
		await dismissTakeCompDialog(page, dialog);
		await chooseTrackMenuAction(page, editor, null, 'Unlock track');

		dialog = await openTakeCompDialog(page, editor);
		const takeResumeBaseline = await audioResumeCount(page);
		await dialog.getByRole('button', { name: 'Audition Take A', exact: true }).click();
		await expect.poll(() => audioResumeCount(page)).toBeGreaterThan(takeResumeBaseline);
		const laneResumeBaseline = await audioResumeCount(page);
		await dialog.getByRole('button', { name: 'Audition lane', exact: true }).first().click();
		await expect.poll(() => audioResumeCount(page)).toBeGreaterThan(laneResumeBaseline);

		const sharedBoundary = dialog.getByText('Shared boundary: region-a → region-b', { exact: true }).locator('..');
		await sharedBoundary.locator('[data-timecode-direct-entry]').fill('4800');
		await sharedBoundary.getByRole('button', { name: 'Apply shared boundary', exact: true }).click();
		await expectCompRegion(firstRegion, 100, 4_800);
		await expectCompRegion(secondRegion, 4_800, 10_000);

		await firstRegion.locator('[data-timecode-direct-entry]').first().fill('200');
		await firstRegion.getByRole('button', { name: 'Apply start', exact: true }).click();
		await expectCompRegion(firstRegion, 200, 4_800);

		await dialog.getByRole('button', { name: 'Select Take B', exact: true }).click();
		await expect(dialog.getByRole('button', { name: 'Select Take B', exact: true })).toHaveAttribute('aria-pressed', 'true');
		await directTimecodeInput(dialog, 'Range start sample').fill('2500');
		await directTimecodeInput(dialog, 'Range end sample').fill('3500');
		await dialog.getByRole('button', { name: 'Promote range', exact: true }).click();
		await expect(dialog.getByRole('table', { name: 'Comp regions', exact: true }).getByRole('row')).toHaveCount(5);
		await expect(dialog.getByRole('button', { name: 'Select Take B', exact: true })).toHaveAttribute('aria-pressed', 'true');
		await expect(dialog.getByRole('button', { name: 'Select Take A', exact: true })).toHaveAttribute('aria-pressed', 'false');

		// WebKit does not implement forced-color-adjust, so its computed value is
		// empty there rather than the authored 'none'.
		if (browserName !== 'webkit') {
			await page.emulateMedia({ forcedColors: 'active' });
			await expect(dialog.getByRole('button', { name: 'Select Take B', exact: true })).toHaveCSS('forced-color-adjust', 'none');
		}
		await dialog.getByRole('button', { name: 'Flatten comp', exact: true }).click();
		await expect(dialog.locator('[data-take-comp-empty]')).toContainText('This project has no take groups yet.');
		await expect(clipByName(editor, 'group-a — flattened take.wav')).toBeVisible();
		await expect(dialog).toContainText('Take comp flattened.');

		await page.emulateMedia({ forcedColors: 'none' });
		await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
		await editor.getByRole('button', { name: 'Undo', exact: true }).click();
		dialog = await openTakeCompDialog(page, editor);
		await expect(dialog.getByRole('table', { name: 'Comp regions', exact: true }).getByRole('row')).toHaveCount(5);
		await dialog.getByRole('button', { name: 'Remove take group', exact: true }).click();
		await expect(dialog.locator('[data-take-comp-empty]')).toBeVisible();
		await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
		await editor.getByRole('button', { name: 'Undo', exact: true }).click();
		dialog = await openTakeCompDialog(page, editor);
		await expect(dialog.locator('[data-take-comp-group]')).toBeVisible();
		await dismissTakeCompDialog(page, dialog);
		expect(errors).toEqual([]);
	});

	test('Framescaper holds a Soundscaper v1 take-comp project opaquely with no authoring menu', async ({ page }) => {
		await stubStorageEstimate(page, { usage: 1024 ** 2, quota: 2 * 1024 ** 3 });
		const editor = await bootEditor(page, '/framescaper/embed/en/');
		await openTakeCompArchive(editor);
		await expect(editor).toHaveAttribute('data-project-id', /^opaque-project-/u, { timeout: 20_000 });
		await expect(editor).toHaveAttribute('data-edit-block-reason', 'read-only');
		await expect(page.locator('[data-editor-toast="workspace-status-error"]'))
			.toContainText('This project is read-only.');
		await expect(page.getByRole('dialog', { name: 'Project features unavailable', exact: true })).toHaveCount(0);
		await expect(editor.locator(`[data-track-row][data-track-id="${TRACK_ID}"]`)).toHaveCount(0);
		await editor.getByRole('menuitem', { name: 'Tracks', exact: true }).click();
		const menu = page.getByRole('menu', { name: 'Tracks', exact: true });
		await expect(menu.getByRole('menuitem', { name: 'Take lanes and comps', exact: true })).toHaveCount(0);
		await expect(editor.locator('[data-editor-surface="take-comp"]')).toHaveCount(0);
	});
});

function directTimecodeInput(scope, label) {
	return scope.getByRole('group', { name: label, exact: true })
		.locator('..')
		.locator('[data-timecode-direct-entry]');
}

async function expectCompRegion(row, startSample, endSample) {
	await expect(row).toBeVisible();
	const boundaries = row.locator('[data-timecode-direct-entry]');
	await expect(boundaries).toHaveCount(2);
	await expect(boundaries.nth(0)).toHaveValue(String(startSample));
	await expect(boundaries.nth(1)).toHaveValue(String(endSample));
}

async function openTakeCompDialog(page, editor) {
	await chooseTrackMenuAction(page, editor, null, 'Take lanes and comps');
	const dialog = page.getByRole('dialog', { name: 'Take lanes and comps', exact: true });
	await expect(dialog).toBeVisible();
	return dialog;
}

async function dismissTakeCompDialog(page, dialog) {
	// A hover tooltip owns the first Escape, so leave it before testing dismissal.
	await page.mouse.move(1, 1);
	await expect(page.getByRole('tooltip')).toHaveCount(0);
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
}

async function openTakeCompArchive(editor, archive = takeCompArchive()) {
	await editor.locator('[data-aup4-input]').setInputFiles({
		name: 'take-comp-workflow.scape',
		mimeType: SCAPE_MIME_TYPE,
		buffer: await archive,
	});
}

let archivePromise;
function takeCompArchive() { return archivePromise ||= createTakeCompArchive(); }

async function createTakeCompArchive({ offset = 0, activeEnd = 10_000 } = {}) {
	const store = createProjectStore({
		indexedDB: null,
		databaseName: `browser-take-comp-fixture-${String(Date.now())}`,
		preferOpfs: false,
	});
	const sources = [
		createAudioSource({
			id: 'source-a', storageKey: 'source-a', name: 'Take A',
			frameCount: FRAME_COUNT, channelCount: 1, sampleRate: SAMPLE_RATE,
		}),
		createAudioSource({
			id: 'source-b', storageKey: 'source-b', name: 'Take B',
			frameCount: FRAME_COUNT, channelCount: 1, sampleRate: SAMPLE_RATE,
		}),
	];
	try {
		await Promise.all([
			persistTone(store, sources[0], 330),
			persistTone(store, sources[1], 660),
		]);
		const project = createSoundscaperProject({
			id: PROJECT_ID,
			title: 'Browser take comp project',
			now: '2026-08-12T12:00:00.000Z',
			sampleRate: SAMPLE_RATE,
			masterChannels: 1,
			sources,
			tracks: [createAudioTrack({ id: TRACK_ID, name: 'Vocal', clipIds: [] })],
			sequences: [{ id: 'main-sequence', trackIds: [TRACK_ID] }],
			primarySequenceId: 'main-sequence',
			takeGroups: [{
				id: 'group-a', sequenceId: 'main-sequence', trackId: TRACK_ID,
				startSample: offset + 100, endSample: offset + 10_000,
				laneOrder: ['lane-a', 'lane-b'],
				lanes: [{ id: 'lane-a' }, { id: 'lane-b' }],
				takes: [
					{ id: 'take-a', laneId: 'lane-a', sourceId: 'source-a', startSample: offset + 100, endSample: offset + 10_000, sourceStartSample: 0 },
					{ id: 'take-b', laneId: 'lane-b', sourceId: 'source-b', startSample: offset + 100, endSample: offset + 10_000, sourceStartSample: 200 },
				],
				compRegions: [
					{ id: 'region-a', takeId: 'take-a', startSample: offset + 100, endSample: offset + 5_000 },
					{ id: 'region-b', takeId: 'take-b', startSample: offset + 5_000, endSample: offset + activeEnd },
				],
			}],
		});
		const exported = await exportScapeProject(project, store);
		if (!(exported.blob instanceof Blob)) throw new Error('Take comp fixture export did not return a Blob.');
		return Buffer.from(await exported.blob.arrayBuffer());
	} finally {
		await store.close();
	}
}

async function persistTone(store, source, frequency) {
	const writer = await store.beginSourceWrite(source.storageKey, {
		name: source.name,
		mimeType: source.mimeType,
		sampleRate: source.sampleRate,
		channelCount: source.channelCount,
		chunkFrames: source.chunkFrames,
	});
	const samples = new Float32Array(source.frameCount);
	for (let frame = 0; frame < samples.length; frame += 1) {
		samples[frame] = Math.sin(2 * Math.PI * frequency * frame / source.sampleRate) * 0.2;
	}
	await writer.write([samples]);
	await writer.commit();
}

async function installAudioResumeProbe(page) {
	await page.evaluate(() => {
		globalThis.__takeCompAudioResumes = 0;
		const resume = AudioContext.prototype.resume;
		AudioContext.prototype.resume = function captureTakeCompAudioResume(...args) {
			globalThis.__takeCompAudioResumes += 1;
			return resume.apply(this, args);
		};
	});
}

function audioResumeCount(page) {
	return page.evaluate(() => globalThis.__takeCompAudioResumes);
}
