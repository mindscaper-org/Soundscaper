/* SPDX-License-Identifier: AGPL-3.0-only */
import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, collectClientErrors, waitForProjectActivation } from './audio-editor-test-helpers.js';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../../src/common/editor/project-media-factory.ts';
import { createProjectStore } from '../../src/common/editor/storage.js';
import { exportScapeProject } from '../../src/common/editor/scape-project.js';

for (const [warm, pitchCents] of [[false, 1200], [true, 1200], [false, 0]]) test(`${warm ? 'warmed' : 'fresh'} timeline scrub retains ${pitchCents}cents clip pitch`, async ({ page }) => {
	const errors = collectClientErrors(page);
	await page.addInitScript(() => {
		globalThis.__scrubTones = [];
		globalThis.__scrubRequests = [];
		const post = Worker.prototype.postMessage;
		Worker.prototype.postMessage = function (message, ...ports) {
			if (message?.request?.kind === 'playSelection') globalThis.__scrubRequests.push(message.request);
			return Reflect.apply(post, this, [message, ...ports]);
		};
		const connect = AudioNode.prototype.connect;
		AudioNode.prototype.connect = function (destination, ...ports) {
			const result = Reflect.apply(connect, this, [destination, ...ports]);
			if (!(this instanceof AudioWorkletNode) || destination !== this.context.destination) return result;
			const context = this.context;
			const analyser = context.createAnalyser(); analyser.fftSize = 2048;
			Reflect.apply(connect, this, [analyser]);
			const pcm = new Float32Array(analyser.fftSize);
			const interval = setInterval(() => {
				if (context.state === 'closed') { clearInterval(interval); return; }
				analyser.getFloatTimeDomainData(pcm);
				const amplitudes = [1000, 2000].map((frequency) => {
					let real = 0, imaginary = 0;
					for (let frame = 0; frame < pcm.length; frame++) {
						const phase = 2 * Math.PI * frequency * frame / context.sampleRate;
						real += pcm[frame] * Math.cos(phase);
						imaginary += pcm[frame] * Math.sin(phase);
					}
					return 2 * Math.hypot(real, imaginary) / pcm.length;
				});
				if (Math.max(...amplitudes) > .035) {
					globalThis.__scrubTones.push(amplitudes);
					clearInterval(interval);
				}
			}, 12);
			return result;
		};
	});
	const source = createAudioSource({ id: 'source', sampleRate: 48_000, frameCount: 96_000, channelCount: 1 });
	const project = createSoundscaperProject({ id: `scrub-${warm}-${pitchCents}`, sources: [source],
		clips: [createAudioClip({ id: 'clip', sourceId: source.id, sourceDurationFrames: 96_000, durationFrames: 96_000,
			pitchCents, speedRatio: 1, linkPitchAndTempo: false })], tracks: [createAudioTrack({ id: 'voice', clipIds: ['clip'] })] });
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: crypto.randomUUID() }); let file;
	try {
		const writer = await store.beginSourceWrite(source.storageKey, source);
		for (let offset = 0; offset < source.frameCount; offset += source.chunkFrames) await writer.write([
			Float32Array.from({ length: Math.min(source.chunkFrames, source.frameCount - offset) },
				(_, frame) => .25 * Math.sin(2 * Math.PI * 1000 * (offset + frame) / 48_000)),
		]);
		await writer.commit(); const archive = await exportScapeProject(project, store); expect(archive.blob).toBeInstanceOf(Blob);
		file = { name: 'Pitched.sscape', mimeType: 'application/zip', buffer: Buffer.from(await archive.blob.arrayBuffer()) };
	} finally { await store.close(); }
	const editor = await bootEditor(page, '/embed/en/'); await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id); await waitForProjectActivation(editor);
	if (warm) {
		await editor.getByRole('button', { name: 'Play', exact: true }).click();
		await expect.poll(() => page.evaluate(() => globalThis.__scrubTones.length)).toBeGreaterThan(0);
		await editor.getByRole('button', { name: 'Stop', exact: true }).click();
	}
	await page.evaluate(() => { globalThis.__scrubTones = []; });
	const playhead = editor.getByRole('slider', { name: 'Playhead', exact: true }); await playhead.press('Home');
	const box = await playhead.locator('.playhead-cursor__icon').boundingBox(); expect(box).not.toBeNull();
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
	try {
		await expect.poll(() => page.evaluate(() => globalThis.__scrubRequests.length)).toBeGreaterThan(0);
		const requests = await page.evaluate(() => globalThis.__scrubRequests);
		for (const request of requests) expect(request).toEqual({ kind: 'playSelection', start: 0, end: 2400 });
		await expect.poll(() => page.evaluate(() => globalThis.__scrubTones.length)).toBeGreaterThan(0);
		const [original, shifted] = await page.evaluate(() => globalThis.__scrubTones.at(-1));
		expect(pitchCents ? shifted : original).toBeGreaterThan(3 * (pitchCents ? original : shifted));
		await expect(playhead).toHaveAttribute('aria-valuenow', '0');
	} finally { await page.mouse.up(); }
	expect(errors).toEqual([]);
});
