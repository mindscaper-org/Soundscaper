/* SPDX-License-Identifier: AGPL-3.0-only */
import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseCommandAction, collectClientErrors, commitInput, disableNativeSavePicker, openEffectsForTrack,
	waitForEditor, waitForProjectActivation } from './audio-editor-test-helpers.js';
import { savedLimiterCases, savedLimiterProject } from '../../native/soundscaper-tracktion/tests/saved_limiter_fixture.ts';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../../src/common/editor/project-media-factory.ts';
import { tracktionAudioFixtureArchive } from '../helpers/tracktion-wide-rack-archive.ts';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';
import { persistedProject } from './helpers/complex-editing-workflows.js';
import { exportSamples } from './helpers/round2-audio-export.js';

test.use({ browserCoverage: false, bypassCSP: true });
test.describe.configure({ timeout: 60_000 });

for (const lookahead of [0, .1]) test(`saved limiter ${lookahead}s lookahead keeps its release on the audible clock`, async ({ page }) => {
	const source = createAudioSource({ id: 'recording', sampleRate: 48_000, frameCount: 24_000, channelCount: 1 });
	const project = createSoundscaperProject({ id: `limiter-release-${lookahead}`, sources: [source],
		clips: [createAudioClip({ id: 'clip', sourceId: source.id, durationFrames: 24_000, sourceDurationFrames: 24_000 })],
		tracks: [createAudioTrack({ id: 'voice', clipIds: ['clip'], effects: [{ id: 'saved-limiter', type: 'limiter', enabled: true,
			params: { ceiling: 20 * Math.log10(.5), lookahead, release: .01 } }] })] });
	const samples = new Float32Array(source.frameCount).fill(.1);
	samples[12_000] = 1;
	const file = await tracktionAudioFixtureArchive(project, [{ source, pcm: [samples] }], 'Limiter');
	const errors = collectClientErrors(page);
	await disableNativeSavePicker(page);
	await installTracktionListeningCapture(page);
	await observeTracktionRenders(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id, { timeout: 20_000 });
	await waitForProjectActivation(editor);
	const actual = await exportSamples(page, editor);
	const frames = [12_000, 12_001, 12_120, 12_480, 12_960];
	expect(actual[12_000]).toBeCloseTo(.5 * Math.SQRT1_2, 5);
	for (const frame of frames.slice(1)) {
		const expected = .1 * (1 - .5 * Math.exp(-(frame - 12_000) / 480)) * Math.SQRT1_2;
		expect(Math.abs(actual[frame] - expected)).toBeLessThan(.0001);
	}
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: source.frameCount }]);
	const listeningFrames = frames.map(frame => frame + Math.ceil(lookahead * source.sampleRate));
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0), { timeout: 20_000 })
		.toBeGreaterThan(listeningFrames.at(-1));
	const live = await page.evaluate(positions => positions.map(frame => globalThis.__tracktionListening.streams[0][frame]), listeningFrames);
	for (const [index, frame] of frames.entries()) expect(live[index]).toBeCloseTo(actual[frame], 5);
	expect(errors).toEqual([]);
});

test('saved Limiter uses the selected 32-channel sidechain feed in the Routing Graph', async ({ page }) => {
	const scenario = savedLimiterCases.find(({ label }) => label === 'stereo Master with a 32-channel detector');
	const { project, source, pcm, keySource, keyPcm, expected } = savedLimiterProject(scenario);
	const initial = { ...project, mixer: { ...project.mixer, edges: project.mixer.edges.map(edge =>
		edge.id === 'key-feed' ? { ...edge, channelMap: [-1, 0] } : edge) } };
	const file = await tracktionAudioFixtureArchive(initial, [{ source: project.sources.find(({ id }) => id === source.id), pcm },
		{ source: project.sources.find(({ id }) => id === keySource.id), pcm: keyPcm }], 'Saved Limiter sidechain');
	const errors = collectClientErrors(page);
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	const editor = await bootEditor(page, '/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id, { timeout: 20_000 });
	await waitForProjectActivation(editor);
	const sampleFrames = [14_377, 19_529, 24_127, 26_871];
	const dry = await exportSamples(page, editor);
	for (const frame of sampleFrames) expect(dry[frame]).toBeCloseTo(pcm[0][frame], 6);

	await chooseCommandAction(page, editor, 'Window', 'Mixer');
	await editor.locator('[data-mixer-panel]').getByRole('button', { name: 'Routing graph', exact: true }).click();
	await editor.getByRole('button', { name: /sidechain connection from Track: Detector/u }).click();
	const connection = editor.getByRole('complementary', { name: 'Connection inspector', exact: true });
	await connection.getByRole('combobox', { name: /^Destination 2/u }).selectOption({ label: 'Source 32' });
	await connection.getByRole('button', { name: 'Save connection', exact: true }).click();
	await expect.poll(async () => (await persistedProject(page, project.id)).mixer.edges.find(edge => edge.id === 'key-feed').channelMap)
		.toEqual([-1, 31]);
	const limited = await exportSamples(page, editor);
	for (const frame of sampleFrames) expect(limited[frame]).toBeCloseTo(expected[0][frame], 6);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toHaveLength(2);
	expect(errors).toEqual([]);
});

test('saved Limiter changes its ceiling during Tracktion playback and reopens with the edit', async ({ page }) => {
	const source = createAudioSource({ id: 'tone', sampleRate: 48_000, frameCount: 384_000, channelCount: 2 });
	const project = createSoundscaperProject({ sources: [source],
		clips: [{ id: 'clip', sourceId: source.id, durationFrames: source.frameCount }],
		tracks: [{ id: 'programme', name: 'Programme', clipIds: ['clip'], effects: [{ id: 'limiter', type: 'limiter', enabled: true,
			params: { ceiling: -6, lookahead: .02381, release: .037 } }] }],
	});
	const pcm = [.25, -.25].map(value => new Float32Array(source.frameCount).fill(value));
	const file = await tracktionAudioFixtureArchive(project, [{ source, pcm }], 'Saved Limiter controls');
	const errors = collectClientErrors(page);
	await installTracktionListeningCapture(page);
	let editor = await bootEditor(page, '/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id, { timeout: 20_000 });
	await waitForProjectActivation(editor);
	const openLimiter = async () => {
		const panel = await openEffectsForTrack(editor, 0);
		await panel.getByRole('group', { name: 'Limiter', exact: true }).getByRole('button', { name: 'Select effect', exact: true }).click();
		return page.getByRole('dialog', { name: 'Limiter', exact: true }).getByRole('spinbutton', { name: 'Ceiling', exact: true });
	};
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	const playbackLevel = () => page.evaluate(() => {
		const pcm = globalThis.__tracktionListening.streams[0];
		return pcm?.length > 4096 ? Math.abs(pcm.at(-1)) : 0;
	});
	await expect.poll(playbackLevel, { timeout: 20_000 }).toBeCloseTo(.25, 5);
	const ceiling = await openLimiter();
	await expect(ceiling).toHaveValue('-6');
	await commitInput(ceiling, '-18');
	await expect.poll(playbackLevel).toBeCloseTo(10 ** (-18 / 20), 5);
	expect(await page.evaluate(() => ({ streams: globalThis.__tracktionListening.streams.length,
		ceiling: globalThis.__tracktionListening.rackEdits.at(-1)?.settings.ceiling }))).toEqual({ streams: 1, ceiling: -18 });
	await editor.getByRole('button', { name: 'Stop', exact: true }).press('Enter');
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	await page.reload();
	editor = await waitForEditor(page);
	await waitForProjectActivation(editor);
	await expect(await openLimiter()).toHaveValue('-18');
	expect(errors).toEqual([]);
});
