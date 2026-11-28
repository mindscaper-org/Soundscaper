/* SPDX-License-Identifier: AGPL-3.0-only */
import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, waitForProjectActivation } from './audio-editor-test-helpers.js';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../../src/common/editor/project-media-factory.ts';
import { createProjectStore } from '../../src/common/editor/storage.js';
import { exportScapeProject } from '../../src/common/editor/scape-project.js';

import { installTracktionListeningCapture, toggleVisibleMetronome } from './helpers/tracktion-listening-capture.js';

test.use({ bypassCSP: true });

for (const end of [.4, .5, .501, .75]) test(`Play selection has no audible metronome signal beyond ${end}s`, async ({ page }) => {
	await installTracktionListeningCapture(page);
	const source = createAudioSource({ id: 'silence', sampleRate: 48_000, frameCount: 48_000, channelCount: 1 });
	const project = createSoundscaperProject({ id: `selection-terminal-${end}`, sampleRate: 48_000, sources: [source],
		clips: [createAudioClip({ id: 'clip', sourceId: source.id, durationFrames: 48_000, sourceDurationFrames: 48_000 })],
		tracks: [createAudioTrack({ id: 'track', name: 'Silent bed', clipIds: ['clip'] })],
		selection: { startFrame: 0, endFrame: Math.round(end * 48_000), trackIds: ['track'], clipIds: [] } });
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: crypto.randomUUID() });
	let blob;
	try {
		const writer = await store.beginSourceWrite(source.storageKey, source);
		await writer.write([new Float32Array(source.frameCount)]); await writer.commit();
		blob = (await exportScapeProject(project, store)).blob;
	} finally { await store.close(); }
	const editor = await bootEditor(page, '/embed/en/');
	await editor.locator('[data-aup4-input]').setInputFiles({ name: 'Selection.sscape', mimeType: 'application/zip', buffer: Buffer.from(await blob.arrayBuffer()) });
	await expect(editor).toHaveAttribute('data-project-id', project.id); await waitForProjectActivation(editor);
	await toggleVisibleMetronome(page, editor);
	await editor.getByRole('button', { name: 'Play options', exact: true }).click();
	await page.getByRole('menu', { name: 'Play options', exact: true }).getByRole('menuitem', { name: /^Play selection(?:\s|$)/u }).click();
	const frames = Math.round(end * 48_000);
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length)).toBe(frames);
	await expect(editor.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
	const { streams: [pcm], legacyClicks } = await page.evaluate(() => globalThis.__tracktionListening);
	expect(legacyClicks).toBe(0);
	expect(Math.max(...pcm.slice(0, 240).map(Math.abs))).toBeGreaterThan(.04);
	const last = Math.max(0, ...pcm.slice(24_000).map(Math.abs));
	// At .501s the attack has only 48 frames to reach its 2ms peak.
	if (end === .501) {
		expect(last).toBeGreaterThan(.0002);
		expect(last).toBeLessThan(.004);
	}
	if (end === .75) expect(last).toBeGreaterThan(.08);
});
