/* SPDX-License-Identifier: AGPL-3.0-only */

import { unzipSync } from 'fflate';
import { createAudioClip, createAudioSource, createAudioTrack } from '../../src/common/editor/project-media-factory.ts';
import { exportScapeProject } from '../../src/common/editor/scape-project.js';
import { createProjectStore } from '../../src/common/editor/storage.js';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';
import { directMainChangeFrame, tracktionDirectMainProject } from '../../native/soundscaper-tracktion/tests/direct_main_fixture.ts';
import { implicitRoutingProject, implicitRoutingStep } from '../../native/soundscaper-tracktion/tests/implicit_routing_fixture.ts';
import { masterRoutingChangeFrame, tracktionMasterRoutingProject } from '../../native/soundscaper-tracktion/tests/master_routing_fixture.ts';
import { tracktionCueProject } from '../helpers/tracktion-cue-project.ts';
import { assignmentChangeFrame, tracktionParallelAssignmentProject } from '../../native/soundscaper-tracktion/tests/parallel_assignment_fixture.ts';
import { rackWidthCases, rackWidthProbeFrames, rackWidthProject } from '../../native/soundscaper-tracktion/tests/rack_width_fixture.ts';
import { implicitSurroundProject, implicitSurroundRoutes, surroundRouteStep, tracktionSurroundProject } from '../../native/soundscaper-tracktion/tests/surround_routing_fixture.ts';
import { gateStep, multichannelGateProject } from '../../native/soundscaper-tracktion/tests/multichannel_gate_fixture.ts';
import { tracktionVcaProject } from '../helpers/tracktion-vca-project.ts';
import { readWavePcm } from '../helpers/read-wave-pcm.ts';
import { tracktionAudioFixtureArchive } from '../helpers/tracktion-wide-rack-archive.ts';
import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseCommandAction, chooseDropdown, disableNativeSavePicker, openExportDialog,
	readDownloadBytes, waitForProjectActivation } from './audio-editor-test-helpers.js';
import { exportSamples } from './helpers/round2-audio-export.js';
import { chooseTrackMenuAction } from './helpers/track-menu.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';
import { expectTracktionSurroundRack } from './helpers/tracktion-wide-rack-checks.ts';
import { persistedProject } from './helpers/complex-editing-workflows.js';

test.use({ browserCoverage: false, bypassCSP: true });

test('the Mixer auditions Master gain and pan through Tracktion during playback', async ({ page }) => {
	const source = createAudioSource({ id: 'tone', sampleRate: 48_000, frameCount: 768_000, channelCount: 2 });
	const masterStrip = { kind: 'master' };
	const project = createSoundscaperProject({ id: 'master-fader-preview', sources: [source],
		tracks: [createAudioTrack({ id: 'voice', name: 'Voice', clipIds: ['clip'] })],
		clips: [createAudioClip({ id: 'clip', sourceId: source.id, durationFrames: source.frameCount })],
		automationLanes: [{ id: 'master-gain', address: { kind: 'strip', strip: masterStrip, parameterId: 'gain' },
			timebase: 'absolute-samples', points: [{ id: 'start', position: 0, value: .5 },
				{ id: 'step', position: 336_000, value: .25 }], segments: [{ kind: 'hold' }] }],
	});
	const { file } = await routingArchive(project, source);
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	await chooseCommandAction(page, editor, 'Window', 'Mixer');
	const master = editor.locator('.kw-audio-editor__mixer-channel--master');
	const fader = master.getByRole('slider', { name: /volume$/u });
	const pan = master.getByRole('slider', { name: /^Pan:/u });
	const track = await fader.locator('.mixer-fader__track').boundingBox();
	expect(track).not.toBeNull();
	const max = Number(await fader.getAttribute('aria-valuemax'));
	const min = Number(await fader.getAttribute('aria-valuemin'));
	const x = track.x + track.width / 2;
	const y = track.y + track.height * max / (max - min);
	const level = () => settledListeningLevel(page);

	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(level).toBeCloseTo(.125, 4);
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x, y + track.height / 3);
	const db = Number(await fader.getAttribute('aria-valuenow'));
	expect(db).toBeLessThan(-10);
	// The slider's accessible value rounds the pointer position to one decimal in dB.
	await expect.poll(async () => 20 * Math.log10(await level() / .25)).toBeCloseTo(db, 1);
	expect((await persistedProject(page, project.id)).master.gain).toBe(1);
	await page.mouse.up();
	await expect.poll(async () => 20 * Math.log10((await persistedProject(page, project.id)).master.gain)).toBeCloseTo(db, 1);
	await expect.poll(level).toBeCloseTo(.125, 4);

	await pan.focus();
	await page.keyboard.down('End');
	await expect.poll(level).toBeCloseTo(0, 5);
	await page.keyboard.press('Escape');
	await page.keyboard.up('End');
	await expect.poll(level).toBeCloseTo(.125, 4);
	await expect.poll(level, { timeout: 10_000 }).toBeCloseTo(.0625, 4);
	expect((await persistedProject(page, project.id)).master.pan).toBe(0);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();
});

test('Tracktion preserves Master pre-fader routing when the Mixer mutes Master', async ({ page }) => {
	const { project, source } = tracktionMasterRoutingProject({ viaBuses: true });
	const { file } = await routingArchive(project, source);
	await installTracktionListeningCapture(page);
	await observeTracktionRenders(page);
	await disableNativeSavePicker(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	await chooseCommandAction(page, editor, 'Window', 'Mixer');
	const master = editor.locator('.kw-audio-editor__mixer-channel--master');
	const mute = master.getByRole('button', { name: 'Mute', exact: true });
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => settledListeningLevel(page)).toBeCloseTo(.03125, 5);
	await mute.click();
	await expect.poll(() => settledListeningLevel(page)).toBeCloseTo(.09375, 5);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();

	const samples = await exportSamples(page, editor);
	expect(samples[masterRoutingChangeFrame - 1]).toBeCloseTo(.03125, 5);
	expect(samples[masterRoutingChangeFrame]).toBeCloseTo(.09375, 5);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: source.frameCount }]);
});

test('Tracktion plays direct Main assignments around the master fader and effect rack', async ({ page }) => {
	const { project, source } = tracktionDirectMainProject();
	const { file } = await routingArchive(project, source);
	await installTracktionListeningCapture(page);
	await observeTracktionRenders(page);
	await disableNativeSavePicker(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	await chooseCommandAction(page, editor, 'Window', 'Mixer');
	await editor.locator('[data-mixer-panel]').getByRole('button', { name: 'Routing graph', exact: true }).click();
	const graph = editor.locator('[data-soundscaper-routing-graph]');
	await graph.getByRole('button', { name: /assignment connection from Master to Output: Main output/u }).click();
	const inspector = graph.getByRole('complementary', { name: 'Connection inspector', exact: true });

	const before = await exportSamples(page, editor);
	expect(before[directMainChangeFrame - 1]).toBeCloseTo(-.0625, 5);
	expect(before[directMainChangeFrame]).toBeCloseTo(-.125, 5);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => settledListeningLevel(page)).toBeCloseTo(-.125, 5);
	await inspector.getByRole('checkbox', { name: 'Enabled', exact: true }).uncheck();
	await inspector.getByRole('button', { name: 'Save connection', exact: true }).click();
	await expect.poll(() => settledListeningLevel(page)).toBeCloseTo(-.09375, 5);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();

	const after = await exportSamples(page, editor);
	expect(after[directMainChangeFrame - 1]).toBeCloseTo(-.03125, 5);
	expect(after[directMainChangeFrame]).toBeCloseTo(-.09375, 5);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([
		{ start: 0, end: source.frameCount }, { start: 0, end: source.frameCount },
	]);
});

test('Tracktion plays and exports a custom channel map edited in the Routing Graph', async ({ page }) => {
	const source = createAudioSource({ id: 'tone', sampleRate: 48_000, frameCount: 576_000, channelCount: 2 });
	const base = createSoundscaperProject({ id: 'tracktion-channel-map', sources: [source],
		tracks: [createAudioTrack({ id: 'voice', name: 'Voice', clipIds: ['clip'] })],
		clips: [createAudioClip({ id: 'clip', sourceId: source.id, durationFrames: source.frameCount })] });
	const project = createSoundscaperProject({ ...base, mixer: { ...base.mixer,
		edges: base.mixer.edges.map(edge => edge.source.kind === 'track' ? { ...edge, id: 'voice-mapped', channelMap: [1, 0] } : edge),
	} });
	const { file } = await routingArchive(project, source);
	await installTracktionListeningCapture(page, 1);
	await observeTracktionRenders(page);
	await disableNativeSavePicker(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	await chooseCommandAction(page, editor, 'Window', 'Mixer');
	await editor.locator('[data-mixer-panel]').getByRole('button', { name: 'Routing graph', exact: true }).click();
	const graph = editor.locator('[data-soundscaper-routing-graph]');
	await graph.getByRole('button', { name: /assignment connection from Track: Voice to Master/u }).click();
	const inspector = graph.getByRole('complementary', { name: 'Connection inspector', exact: true });
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => settledListeningLevel(page)).toBeCloseTo(.25, 5);
	await inspector.getByRole('combobox', { name: /^Destination 2/u }).selectOption({ label: 'Silence' });
	await inspector.getByRole('button', { name: 'Save connection', exact: true }).click();
	await expect.poll(() => settledListeningLevel(page)).toBeCloseTo(0, 5);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();

	const delivery = await openExportDialog(page, editor);
	await delivery.getByRole('button', { name: 'Export', exact: true }).click();
	const link = delivery.locator('[data-export-download]');
	await expect(link).toHaveAttribute('href', /^blob:/u, { timeout: 20_000 });
	const bytes = await readDownloadBytes(page, link);
	const { channels } = readWavePcm(bytes);
	expect(channels).toHaveLength(2);
	expect(channels[0][48_000]).toBeCloseTo(-.125, 5);
	expect(channels[1][48_000]).toBeCloseTo(0, 5);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: source.frameCount }]);
});

for (const mode of ['send', 'mono-output']) test(`Tracktion keeps the implicit ${mode} route through playback and export`, async ({ page }) => {
	const { project, source, programme, delivery } = implicitRoutingProject(mode);
	const { file } = await routingArchive(project, source);
	await installTracktionListeningCapture(page, 1);
	await observeTracktionRenders(page);
	await disableNativeSavePicker(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	await chooseCommandAction(page, editor, 'Window', 'Mixer');
	await editor.locator('[data-mixer-panel]').getByRole('button', { name: 'Routing graph', exact: true }).click();
	const connection = mode === 'send' ? /send connection from Track: Voice to Send: Return/u
		: /assignment connection from Track: Voice to Master, .*0 channel map/u;
	await editor.getByRole('button', { name: connection }).click();
	const inspector = editor.getByRole('complementary', { name: 'Connection inspector', exact: true });
	const level = () => settledListeningLevel(page);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(level).toBeCloseTo(programme[1] * 2, 5);
	await expect.poll(level).toBeCloseTo(programme[1], 5);
	await inspector.getByRole('checkbox', { name: 'Enabled', exact: true }).uncheck();
	await inspector.getByRole('button', { name: 'Save connection', exact: true }).click();
	await expect.poll(level).toBeCloseTo(0, 5);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();
	await chooseCommandAction(page, editor, 'Edit', 'Undo');

	const dialog = await openExportDialog(page, editor);
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	const link = dialog.locator('[data-export-download]');
	await expect(link).toHaveAttribute('href', /^blob:/u, { timeout: 20_000 });
	const { channels } = readWavePcm(await readDownloadBytes(page, link));
	expect(channels).toHaveLength(delivery.length);
	for (const [channel, samples] of channels.entries()) {
		expect(samples[implicitRoutingStep - 1]).toBeCloseTo(delivery[channel] * 2, 5);
		expect(samples[implicitRoutingStep]).toBeCloseTo(delivery[channel], 5);
	}
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: source.frameCount }]);
});

for (const { type, route, name, dryRight } of [
	{ type: 'delay', route: 'send', name: 'Feedback delay', dryRight: -.03125 },
	{ type: 'lowpass-filter', route: 'mono-pre-fader', name: 'Low-pass filter', dryRight: .0625 * Math.SQRT1_2 },
	{ type: 'gate', route: 'mono-master', name: 'Gate', dryRight: -.015625 },
]) test(`Tracktion changes the routed width when the Mixer powers ${name} on and off`, async ({ page }) => {
	const scenario = rackWidthCases.find(item => item.effect === type && item.route === route);
	const { project, source, samples } = rackWidthProject(scenario);
	const { file } = await routingArchive(project, source, samples);
	await installTracktionListeningCapture(page, 1);
	await observeTracktionRenders(page);
	await disableNativeSavePicker(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	await chooseCommandAction(page, editor, 'Window', 'Mixer');
	const mixer = editor.locator('[data-mixer-panel]');
	const effect = mixer.getByRole('button', { name, exact: true });
	const disable = mixer.getByRole('button', { name: 'Disable effect', exact: true });
	const enable = mixer.getByRole('button', { name: 'Enable effect', exact: true });
	const level = () => settledListeningLevel(page);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(level).toBeCloseTo(scenario.before[1], 5);
	await expect.poll(level).toBeCloseTo(scenario.after[1], 5);
	await effect.hover();
	await disable.click();
	await expect.poll(level).toBeCloseTo(dryRight, 5);
	await effect.hover();
	await enable.click();
	await expect.poll(level).toBeCloseTo(scenario.after[1], 5);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();

	const dialog = await openExportDialog(page, editor);
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	const link = dialog.locator('[data-export-download]');
	await expect(link).toHaveAttribute('href', /^blob:/u, { timeout: 20_000 });
	const { channels } = readWavePcm(await readDownloadBytes(page, link));
	expect(channels).toHaveLength(project.masterChannels);
	for (const [channel, pcm] of channels.entries()) {
		expect(pcm[rackWidthProbeFrames[0]]).toBeCloseTo(scenario.before[channel], 5);
		expect(pcm[rackWidthProbeFrames[1]]).toBeCloseTo(scenario.after[channel], 5);
	}
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: source.frameCount }]);
});

test('Tracktion monitors a 5.1 mix and exports all six mapped channels', async ({ page }) => {
	const { project, source, input, before, after } = tracktionSurroundProject();
	const { file } = await routingArchive(project, source, input);
	await installTracktionListeningCapture(page, 1);
	await observeTracktionRenders(page);
	await disableNativeSavePicker(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	await chooseCommandAction(page, editor, 'Window', 'Mixer');
	await editor.locator('[data-mixer-panel]').getByRole('button', { name: 'Routing graph', exact: true }).click();
	await editor.getByRole('button', { name: /assignment connection from Track: Voice to Group: Surround/u }).click();
	const inspector = editor.getByRole('complementary', { name: 'Connection inspector', exact: true });
	const monitorRight = channels => .5 * (channels[1] + Math.SQRT1_2 * (channels[2] + channels[5]));
	const level = () => settledListeningLevel(page);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(level).toBeCloseTo(monitorRight(before), 5);
	await expect.poll(level).toBeCloseTo(monitorRight(after), 5);
	await inspector.getByRole('combobox', { name: /^Destination 6/u }).selectOption({ label: 'Silence' });
	await inspector.getByRole('button', { name: 'Save connection', exact: true }).click();
	const silentRear = channels => [...channels.slice(0, 5), 0];
	await expect.poll(level).toBeCloseTo(monitorRight(silentRear(after)), 5);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();

	const dialog = await openExportDialog(page, editor);
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	const link = dialog.locator('[data-export-download]');
	await expect(link).toHaveAttribute('href', /^blob:/u, { timeout: 20_000 });
	const { channels } = readWavePcm(await readDownloadBytes(page, link));
	expect(channels).toHaveLength(6);
	for (const [channel, pcm] of channels.entries()) {
		expect(pcm[surroundRouteStep - 1]).toBeCloseTo(silentRear(before)[channel], 5);
		expect(pcm[surroundRouteStep]).toBeCloseTo(silentRear(after)[channel], 5);
	}
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: source.frameCount }]);
});

for (const mode of implicitSurroundRoutes) test(`Tracktion plays and exports implicit surround through ${mode}`, async ({ page }) => {
	const { project, source, input, before, after, monitorBefore, monitorAfter } = implicitSurroundProject(mode);
	const editMap = mode === 'direct stereo Main';
	const initial = editMap ? { ...project, mixer: { ...project.mixer, edges: project.mixer.edges.map(edge => edge.id === 'group-master'
		? { ...edge, channelMap: [5, 3] } : edge) } } : project;
	const { file } = await routingArchive(initial, source, input);
	await installTracktionListeningCapture(page);
	await observeTracktionRenders(page);
	await disableNativeSavePicker(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	if (editMap) {
		await chooseCommandAction(page, editor, 'Window', 'Mixer');
		await editor.locator('[data-mixer-panel]').getByRole('button', { name: 'Routing graph', exact: true }).click();
		await editor.getByRole('button', { name: /assignment connection from Group: Surround to Output: Main output/u }).click();
		const inspector = editor.getByRole('complementary', { name: 'Connection inspector', exact: true });
		const rows = inspector.getByRole('checkbox', { name: /Remove row/u });
		await expect(rows).toHaveCount(2);
		for (const row of await rows.all()) await row.check();
		await inspector.getByRole('button', { name: 'Save connection', exact: true }).click();
		await expect.poll(async () => (await persistedProject(page, project.id)).mixer.edges.find(edge => edge.id === 'group-master').channelMap).toEqual([]);
	}
	const level = () => settledListeningLevel(page);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(level).toBeCloseTo(monitorBefore, 5);
	await expect.poll(level).toBeCloseTo(monitorAfter, 5);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();

	const dialog = await openExportDialog(page, editor);
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	const link = dialog.locator('[data-export-download]');
	await expect(link).toHaveAttribute('href', /^blob:/u, { timeout: 20_000 });
	const { channels } = readWavePcm(await readDownloadBytes(page, link));
	expect(channels).toHaveLength(project.masterChannels);
	for (const [channel, pcm] of channels.entries()) {
		expect(pcm[surroundRouteStep - 1]).toBeCloseTo(before[channel], 5);
		expect(pcm[surroundRouteStep]).toBeCloseTo(after[channel], 5);
	}
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: source.frameCount }]);
});

test('the Routing Graph remaps a surround Gate detector through Tracktion', async ({ page }) => {
	const { project, source, takes, expected } = multichannelGateProject('summed 5.1 key');
	const initial = { ...project, mixer: { ...project.mixer, edges: project.mixer.edges.map(edge => edge.id === 'rear-key'
		? { ...edge, channelMap: [-1, -1, 0, -1, -1, -1] } : edge) } };
	const file = await tracktionAudioFixtureArchive(initial, takes, '5.1 Gate key');
	await installTracktionListeningCapture(page);
	await observeTracktionRenders(page);
	await disableNativeSavePicker(page);
	const editor = await bootEditor(page, '/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	await chooseCommandAction(page, editor, 'Window', 'Mixer');
	await editor.locator('[data-mixer-panel]').getByRole('button', { name: 'Routing graph', exact: true }).click();
	await editor.getByRole('button', { name: /sidechain connection from Track: Rear detector/u }).click();
	const inspector = editor.getByRole('complementary', { name: 'Connection inspector', exact: true });
	await inspector.getByRole('combobox', { name: /^Destination 3/u }).selectOption({ label: 'Source 6' });
	await inspector.getByRole('button', { name: 'Save connection', exact: true }).click();
	await expect.poll(async () => (await persistedProject(page, project.id)).mixer.edges.find(edge => edge.id === 'rear-key').channelMap)
		.toEqual([-1, -1, 5, -1, -1, -1]);
	await expectTracktionSurroundRack(page, editor, expected, source.frameCount, [12_017, 20_991, 21_056, 23_005, gateStep, gateStep + 877, 41_299]);
});

test('Tracktion plays and exports parallel mixer assignments after an edit in the Routing Graph', async ({ page }) => {
	const { project, source } = tracktionParallelAssignmentProject();
	const { file } = await routingArchive(project, source);
	await disableNativeSavePicker(page);
	await installTracktionListeningCapture(page);
	await observeTracktionRenders(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	await chooseCommandAction(page, editor, 'Window', 'Mixer');
	const mixer = editor.locator('[data-mixer-panel]');
	await mixer.getByRole('button', { name: 'Routing graph', exact: true }).click();
	const graph = mixer.locator('[data-soundscaper-routing-graph]');
	await graph.getByRole('button', { name: /assignment connection from Track: Voice to Group: Music/u }).click();
	const inspector = graph.getByRole('complementary', { name: 'Connection inspector', exact: true });

	const before = await exportSamples(page, editor);
	expect(before[assignmentChangeFrame - 1]).toBeCloseTo(.25 * .234375, 5);
	expect(before[assignmentChangeFrame]).toBeCloseTo(.25 * .28125, 5);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => settledListeningLevel(page)).toBeCloseTo(.25 * .28125, 5);
	await inspector.getByRole('checkbox', { name: 'Enabled', exact: true }).uncheck();
	await inspector.getByRole('button', { name: 'Save connection', exact: true }).click();
	await expect.poll(() => settledListeningLevel(page)).toBeCloseTo(.25 * .2109375, 5);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();

	const after = await exportSamples(page, editor);
	expect(after[assignmentChangeFrame - 1]).toBeCloseTo(.25 * .2109375, 5);
	expect(after[assignmentChangeFrame]).toBeCloseTo(.25 * .2109375, 5);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([
		{ start: 0, end: source.frameCount }, { start: 0, end: source.frameCount },
	]);
});

test('Tracktion plays cue sends and keeps secondary outputs isolated from the editor mix', async ({ page }) => {
	const { project, source } = tracktionCueProject();
	const { file } = await routingArchive(project, source);
	await disableNativeSavePicker(page);
	await installTracktionListeningCapture(page);
	await observeTracktionRenders(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	await chooseCommandAction(page, editor, 'Window', 'Mixer');
	const mixer = editor.locator('[data-mixer-panel]');
	await mixer.getByRole('button', { name: 'Routing graph', exact: true }).click();
	const graph = mixer.locator('[data-soundscaper-routing-graph]');
	const edge = graph.getByRole('button', { name: /send connection from Track: Voice to Cue: Dialogue Cue/u });
	await edge.click();
	const inspector = graph.getByRole('complementary', { name: 'Connection inspector', exact: true });
	const before = await exportSamples(page, editor);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: source.frameCount }]);
	expect(before[48_000]).toBeCloseTo(.375, 5);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => settledListeningLevel(page)).toBeCloseTo(.375, 5);
	await inspector.getByRole('checkbox', { name: 'Enabled', exact: true }).uncheck();
	await inspector.getByRole('button', { name: 'Save connection', exact: true }).click();
	await expect.poll(() => settledListeningLevel(page)).toBeCloseTo(.25, 5);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();
});

test('Tracktion applies overlapping VCAs and keeps the pre-fader send audible when muted', async ({ page }) => {
	const { project, source } = tracktionVcaProject();
	const { file } = await routingArchive(project, source);
	await disableNativeSavePicker(page);
	await installTracktionListeningCapture(page);
	await observeTracktionRenders(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	await chooseCommandAction(page, editor, 'Window', 'Mixer');
	const mixer = editor.locator('[data-mixer-panel]');
	await mixer.getByRole('button', { name: 'Routing graph', exact: true }).click();
	const graph = mixer.locator('[data-soundscaper-routing-graph]');
	await graph.locator('[data-routing-node="vca:programme"] .kw-routing-graph__node-main').click();
	const inspector = graph.getByRole('complementary', { name: 'Routing inspector', exact: true });
	const save = inspector.getByRole('button', { name: 'Save VCA', exact: true });
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	// The voice feeds both the group and post send after its two VCAs. The pre send stays at input level.
	await expect.poll(() => settledListeningLevel(page)).toBeCloseTo(.140625, 5);
	await inspector.getByRole('spinbutton', { name: 'Gain', exact: true }).fill('1');
	await save.click();
	await expect.poll(() => settledListeningLevel(page)).toBeCloseTo(.171875, 5);
	await inspector.getByRole('checkbox', { name: 'Mute', exact: true }).check();
	await save.click();
	await expect.poll(() => settledListeningLevel(page)).toBeCloseTo(.125, 5);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();
	const exported = await exportSamples(page, editor);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: source.frameCount }]);
	expect(exported).toHaveLength(source.frameCount);
	expect(exported[48_000]).toBeCloseTo(.125, 5);
	const delivery = await openExportDialog(page, editor);
	await chooseDropdown(page, delivery.locator('[data-export-field="output"]'), 'Individual stems (split by tracks)');
	await delivery.getByRole('button', { name: 'Export', exact: true }).click();
	const archive = await readDownloadBytes(page, delivery.locator('[data-export-download]'));
	const stems = Object.values(unzipSync(archive));
	expect(stems).toHaveLength(1);
	const { channels: [left, right] } = readWavePcm(stems[0]);
	expect(left[48_000]).toBeCloseTo(.25, 5);
	expect(right[48_000]).toBeCloseTo(-.125, 5);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([
		{ start: 0, end: source.frameCount }, { start: 0, end: source.frameCount },
	]);
});

for (const kind of ['assignment', 'send']) test(`Tracktion auditions and cancels Routing Graph ${kind} automation`, async ({ page }) => {
	const { project, file } = await routingGestureArchive(kind);
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	const track = editor.locator('[data-track-row][data-track-id="voice"]');
	await chooseTrackMenuAction(page, editor, track, 'Add automation');
	await track.getByRole('combobox', { name: 'Automation parameter' }).selectOption({ label: kind === 'send' ? 'Send to Pre' : 'Assignment to Master' });
	await track.getByRole('combobox', { name: 'Automation mode' }).selectOption('touch');
	await chooseCommandAction(page, editor, 'Window', 'Mixer');
	const mixer = editor.locator('[data-mixer-panel]');
	await mixer.getByRole('button', { name: 'Routing graph', exact: true }).click();
	const graph = mixer.locator('[data-soundscaper-routing-graph]');
	await graph.locator('[data-routing-edge="voice-preview"]').click();
	const level = graph.getByLabel('Level (dB)', { exact: true });
	const playhead = editor.getByRole('slider', { name: 'Playhead', exact: true });
	const frame = async () => Number(await playhead.getAttribute('aria-valuenow'));
	const peak = () => page.evaluate(() => {
		const window = globalThis.__tracktionListening.streams.at(-1)?.slice(-512) ?? [];
		return window.length === 512 ? Math.max(...window) : -1;
	});
	const baseline = await persistedProject(page, project.id);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(peak).toBeCloseTo(.05, 4);
	await level.fill('0');
	await expect.poll(peak, { timeout: 2_000 }).toBeCloseTo(.25, 4);
	await level.press('Escape');
	await expect.poll(peak).toBeCloseTo(.05, 4);
	await expect.poll(frame, { timeout: 10_000 }).toBeGreaterThan(211_200);
	await expect.poll(peak).toBeCloseTo(.2, 4);
	const canceled = await persistedProject(page, project.id);
	expect(canceled.revision).toBe(baseline.revision);
	expect(canceled.automationLanes).toEqual(baseline.automationLanes);
	await level.fill('-12');
	await expect.poll(peak).toBeCloseTo(.25 * 10 ** (-12 / 20), 4);
	const start = await frame();
	await expect.poll(frame).toBeGreaterThan(start + 7_200);
	await level.press('Tab');
	await expect.poll(async () => (await persistedProject(page, project.id)).automationLanes[0].points
		.some(({ id }) => id.startsWith('automation-capture-'))).toBe(true);
	const released = await frame();
	await expect.poll(frame).toBeGreaterThan(released + 9_600);
	await expect.poll(peak).toBeCloseTo(.2, 4);
	const saved = await persistedProject(page, project.id);
	expect(saved.mixer.edges.find(({ id }) => id === 'voice-preview').level).toBe(0);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();
});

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
	return await routingArchive(project, source);
}

async function routingGestureArchive(kind) {
	const source = createAudioSource({ id: 'tone', sampleRate: 48_000, frameCount: 576_000, channelCount: 2 });
	const voice = { kind: 'track', id: 'voice' };
	const base = createSoundscaperProject({ id: `route-preview-${kind}`, sources: [source],
		tracks: [createAudioTrack({ id: 'voice', name: 'Voice', clipIds: ['clip'] })],
		clips: [createAudioClip({ id: 'clip', sourceId: source.id, durationFrames: source.frameCount, sourceDurationFrames: source.frameCount })] });
	const bus = { kind: 'mixer-node', id: 'pre' };
	const send = kind === 'send';
	const edges = base.mixer.edges.map(edge => edge.source.kind === 'track'
		? { ...edge, id: send ? edge.id : 'voice-preview', level: 0 } : edge);
	if (send) edges.push(
		{ id: 'voice-preview', kind: 'send', source: voice, destination: bus, position: 'pre-fader', level: 0, enabled: true, channelMap: [0, 1] },
		{ id: 'pre-master', kind: 'assignment', source: bus, destination: { kind: 'master' }, position: 'post-fader', level: 1, enabled: true, channelMap: [0, 1] });
	const project = createSoundscaperProject({ ...base,
		mixer: { ...base.mixer, edges, sends: send ? [{ id: 'pre', name: 'Pre', color: '#405060', gain: 1, pan: 0, mute: false, solo: false,
			collapsed: false, effectsActive: true, effects: [], channelCount: 2 }] : [] },
		automationLanes: [levelLane('voice-preview', 192_000, .2, .8, 'hold')],
	});
	return await routingArchive(project, source);
}

async function routingArchive(project, source, samples = [.25, -.125]) {
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: crypto.randomUUID() });
	try {
		const writer = await store.beginSourceWrite(source.storageKey, source);
		for (let frame = 0; frame < source.frameCount; frame += source.chunkFrames) {
			const length = Math.min(source.chunkFrames, source.frameCount - frame);
			await writer.write(samples.map(sample => new Float32Array(length).fill(sample)));
		}
		await writer.commit();
		const { blob } = await exportScapeProject(project, store);
		expect(blob).toBeTruthy();
		return { project, file: { name: 'Send automation.sscape', mimeType: 'application/zip', buffer: Buffer.from(await blob.arrayBuffer()) } };
	} finally { await store.close(); }
}

function settledListeningLevel(page) {
	return page.evaluate(() => {
		const samples = globalThis.__tracktionListening.streams.at(-1)?.slice(-512) ?? [];
		return samples.length === 512 && Math.max(...samples) - Math.min(...samples) < .00001 ? samples[0] : -1;
	});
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
