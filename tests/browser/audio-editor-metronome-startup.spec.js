/* SPDX-License-Identifier: AGPL-3.0-only */
import { installLiveOutputObserver } from './helpers/live-output-observer.js';
import { installTracktionListeningCapture, toggleVisibleMetronome } from './helpers/tracktion-listening-capture.js';
import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, waitForProjectActivation } from './audio-editor-test-helpers.js';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../../src/common/editor/project-media-factory.ts';
import { createProjectStore } from '../../src/common/editor/storage.js';
import { exportScapeProject } from '../../src/common/editor/scape-project.js';

// Permit the test-only blob worklet without changing the shipped script policy.
test.use({ browserCoverage: false, bypassCSP: true });

async function observeActualClicks(page) {
	await installLiveOutputObserver(page, '__metronomeMaster', { observeMaster: false });
	await page.addInitScript(() => {
		globalThis.__selectionMetronome = { starts: [], clicks: [], context: null, contexts: [] };
		const NativeContext = AudioContext;
		globalThis.AudioContext = new Proxy(NativeContext, { construct(target, args) {
			const context = Reflect.construct(target, args);
			globalThis.__selectionMetronome.contexts.push(context);
			return context;
		} });
		const begin = AudioBufferSourceNode.prototype.start;
		AudioBufferSourceNode.prototype.start = function (...args) {
			if (this.context instanceof NativeContext && this.buffer?.length >= 48_000) {
				globalThis.__selectionMetronome.context = this.context;
				globalThis.__selectionMetronome.starts.push(args[0] ?? this.context.currentTime);
			}
			return Reflect.apply(begin, this, args);
		};
		const Worklet = AudioWorkletNode;
		globalThis.AudioWorkletNode = new Proxy(Worklet, { construct(target, args) {
			const node = Reflect.construct(target, args);
			if (args[1] === 'kw-audio-chunk-stream') {
				const post = node.port.postMessage;
				node.port.postMessage = function (value, ...rest) {
					if (value.type === 'play-stream') {
						globalThis.__selectionMetronome.context = node.context;
						globalThis.__selectionMetronome.starts.push(value.contextStartFrame / node.context.sampleRate);
					}
					return Reflect.apply(post, this, [value, ...rest]);
				};
			}
			return node;
		} });
		const outputs = new WeakMap(), connect = AudioNode.prototype.connect;
		AudioNode.prototype.connect = function (...args) {
			const result = Reflect.apply(connect, this, args);
			if (args[0] instanceof AudioNode) outputs.set(this, [...(outputs.get(this) ?? []), args[0]]);
			return result;
		};
		const start = OscillatorNode.prototype.start;
		OscillatorNode.prototype.start = function (...args) {
			const gain = (outputs.get(this) ?? []).find(node => node instanceof GainNode);
			if (!gain) throw new Error('The metronome observation requires its actual envelope gain.');
			const click = { time: args[0] ?? this.context.currentTime, peak: 0, finished: false };
			globalThis.__selectionMetronome.clicks.push(click);
			const stop = globalThis.__observeLiveOutput(gain, sample => {
				click.peak = Math.max(click.peak, sample.peak);
				if (sample.time > click.time + .3) { click.finished = true; stop(); }
			});
			return Reflect.apply(start, this, args);
		};
	});
}

for (const { name, lookahead, rate, signature, loopEnd } of [
	{ name: 'dry selection', lookahead: 0, rate: 1 },
	{ name: 'latency-compensated selection', lookahead: 100, rate: 1 },
	{ name: 'double-speed playback', lookahead: 0, rate: 2 },
	{ name: 'a 6/8 selection', lookahead: 0, rate: 1, signature: { numerator: 6, denominator: 8 } },
	{ name: 'a loop with a non-beat end', lookahead: 0, rate: 1, loopEnd: 25_001 },
]) test(`metronome starts on the original frame-zero downbeat during ${name}`, async ({ page }) => {
	if (lookahead) await observeActualClicks(page);
	else await installTracktionListeningCapture(page);
	const source = createAudioSource({ id: 'silence', sampleRate: 48_000, frameCount: 96_000, channelCount: 1 });
	const project = createSoundscaperProject({ id: `initial-metronome-${lookahead}-${rate}`, sampleRate: 48_000, sources: [source],
		...(signature && { tempo: { bpm: 120, timeSignature: signature } }),
		...(loopEnd && { loop: { enabled: true, startFrame: 0, endFrame: loopEnd } }),
		clips: [createAudioClip({ id: 'clip', sourceId: source.id, durationFrames: source.frameCount, sourceDurationFrames: source.frameCount })],
		tracks: [createAudioTrack({ id: 'track', name: 'Silent bed', clipIds: ['clip'],
			effects: lookahead ? [{ id: 'compressor', type: 'audacity-compressor', enabled: true, params: { lookaheadMs: lookahead } }] : [] })],
		selection: { startFrame: 0, endFrame: signature ? 48_000 : 19_200, trackIds: ['track'], clipIds: [] } });
	const editor = await openSilentMetronomeProject(page, project, source);
	if (lookahead) await page.evaluate(() => Promise.all(globalThis.__selectionMetronome.contexts
		.filter(context => context.state !== 'closed').map(context => globalThis.__prepareLiveOutputObservation(context))));
	await toggleVisibleMetronome(page, editor);
	if (rate !== 1) {
		await editor.getByRole('button', { name: 'Play options', exact: true }).click();
		const slider = page.getByRole('menu', { name: 'Play options', exact: true }).getByRole('slider', { name: 'Playback speed', exact: true });
		await slider.fill(String(rate));
		await expect(slider).toHaveValue(String(rate));
		await page.keyboard.press('Escape');
		await editor.getByRole('button', { name: 'Play at speed', exact: true }).click();
	} else if (loopEnd) {
		await editor.getByRole('button', { name: 'Play', exact: true }).click();
	} else {
		await editor.getByRole('button', { name: 'Play options', exact: true }).click();
		await page.getByRole('menu', { name: 'Play options', exact: true }).getByRole('menuitem', { name: /^Play selection(?:\s|$)/u }).click();
	}
	if (!lookahead) {
		const lastPulse = signature ? 36_000 : loopEnd ?? (rate === 2 ? 12_000 : 0);
		await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0)).toBeGreaterThan(lastPulse + 960);
		const { streams: [pcm], settings, legacyClicks } = await page.evaluate(() => globalThis.__tracktionListening);
		expect(settings[0]).toEqual({ kind: 'setPlaybackMonitoring', enabled: true, gain: 1, rate });
		expect(legacyClicks).toBe(0);
		expect(Math.max(...pcm.slice(0, 240).map(Math.abs))).toBeGreaterThan(.04);
		if (lastPulse) expect(Math.max(...pcm.slice(lastPulse, lastPulse + 240).map(Math.abs))).toBeGreaterThan(.04);
		if (signature) {
			const correlate = (start, frequency) => Math.abs(pcm.slice(start, start + 960).reduce((total, value, index) =>
				total + value * Math.sin(2 * Math.PI * frequency * index / 48_000), 0));
			expect(correlate(12_000, 880)).toBeGreaterThan(2 * correlate(12_000, 1100));
			expect(correlate(36_000, 1100)).toBeGreaterThan(2 * correlate(36_000, 880));
		}
		if (rate !== 1 || loopEnd) {
			await editor.getByRole('button', { name: 'Stop', exact: true }).click();
		}
		return;
	}
	await expect.poll(() => page.evaluate(() => globalThis.__selectionMetronome.starts.length)).toBeGreaterThan(0);
	await expect.poll(() => page.evaluate(() => {
		const observation = globalThis.__selectionMetronome;
		return observation.context.currentTime - observation.starts[0];
	})).toBeGreaterThan(1.1);
	await expect(editor.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
	const { starts, clicks } = await page.evaluate(() => ({ starts: globalThis.__selectionMetronome.starts, clicks: globalThis.__selectionMetronome.clicks }));
	const initial = clicks.find(click => Math.abs(click.time - starts[0] - lookahead / 1000) < 1 / 48_000);
	expect(initial, 'the audio-clock frame-zero pulse must be queued before it becomes late').toBeDefined();
	expect(initial.peak, 'the real post-envelope click must be audible').toBeGreaterThan(.01);
});

for (const { mode, rate } of [{ mode: 'musical', rate: 1 }, { mode: 'sampleLocked', rate: 2 }]) {
	test(`Tracktion follows a ${mode} tempo change between compound-meter pulses at ${rate}×`, async ({ page }) => {
		await installTracktionListeningCapture(page);
		const source = createAudioSource({ id: 'silence', sampleRate: 48_000, frameCount: 240_000, channelCount: 1 });
		const project = createSoundscaperProject({
			id: `metronome-${mode}`, sampleRate: 48_000, sources: [source],
			tempoMap: { mode, events: [
				{ id: 'start', beat: 0, bpm: 120, ...(mode === 'sampleLocked' && { samplePosition: 0 }) },
				{ id: 'slower', beat: { num: 19, den: 4 }, bpm: 90, ...(mode === 'sampleLocked' && { samplePosition: 114_000 }) },
			] },
			signatureMap: { events: [
				{ id: 'simple', bar: 0, numerator: 4, denominator: 4 },
				{ id: 'compound', bar: 1, numerator: 6, denominator: 8 },
				{ id: 'triple', bar: 2, numerator: 3, denominator: 4 },
			] },
			tracks: [createAudioTrack({ id: 'track', name: 'Silent bed', clipIds: ['clip'] })],
			clips: [createAudioClip({ id: 'clip', sourceId: source.id, durationFrames: source.frameCount,
				sourceDurationFrames: source.frameCount })],
		});
		const editor = await openSilentMetronomeProject(page, project, source);
		await toggleVisibleMetronome(page, editor);
		if (rate === 1) await editor.getByRole('button', { name: 'Play', exact: true }).click();
		else {
			await editor.getByRole('button', { name: 'Play options', exact: true }).click();
			const speed = page.getByRole('menu', { name: 'Play options', exact: true }).getByRole('slider', { name: 'Playback speed', exact: true });
			await speed.fill(String(rate));
			await expect(speed).toHaveValue(String(rate));
			await page.keyboard.press('Escape');
			await editor.getByRole('button', { name: 'Play at speed', exact: true }).click();
		}
		const expected = [[0, 1320], [24_000, 880], [48_000, 880], [72_000, 880], [96_000, 1320],
			[108_000, 880], [122_000, 880], [138_000, 1100], [154_000, 880], [170_000, 880], [186_000, 1320], [218_000, 880]];
		const length = expected.at(-1)[0] / rate + 960;
		await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0), { timeout: 15_000 }).toBeGreaterThanOrEqual(length);
		const { pcm, legacyClicks } = await page.evaluate(length => ({
			pcm: globalThis.__tracktionListening.streams[0].slice(0, length),
			legacyClicks: globalThis.__tracktionListening.legacyClicks,
		}), length);
		expect(legacyClicks).toBe(0);
		assertClickFrames(pcm, expected.map(([frame, frequency]) => [frame / rate, frequency]));
	});
}

test('Tracktion keeps the click on its sample frame late in a fractional held tempo', async ({ page }) => {
	await installTracktionListeningCapture(page);
	const source = createAudioSource({ id: 'silence', sampleRate: 48_000, frameCount: 48_000, channelCount: 1 });
	const pulse = 279_936_003;
	const project = createSoundscaperProject({
		id: 'long-fractional-tempo', sampleRate: 48_000, sources: [source],
		tempoMap: { mode: 'musical', events: [
			{ id: 'start', beat: 0, bpm: { num: 123_456_789, den: 1_000_000 } },
			{ id: 'slower', beat: 12_001, bpm: 90 },
		] },
		selection: { startFrame: pulse - 64, endFrame: pulse + 4_800, trackIds: ['track'], clipIds: [] },
		tracks: [createAudioTrack({ id: 'track', name: 'Silent bed', clipIds: ['clip'] })],
		clips: [createAudioClip({ id: 'clip', sourceId: source.id, timelineStartFrame: pulse - 128,
			durationFrames: source.frameCount, sourceDurationFrames: source.frameCount })],
	});
	const editor = await openSilentMetronomeProject(page, project, source);
	await toggleVisibleMetronome(page, editor);
	await editor.getByRole('button', { name: 'Play options', exact: true }).click();
	await page.getByRole('menu', { name: 'Play options', exact: true }).getByRole('menuitem', { name: /^Play selection(?:\s|$)/u }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0), { timeout: 15_000 })
		.toBeGreaterThanOrEqual(1024);
	const pcm = await page.evaluate(() => globalThis.__tracktionListening.streams[0].slice(0, 1024));
	assertClickFrames(pcm, [[64, 1320]]);
});

function assertClickFrames(pcm, expected) {
	const frequencies = [880, 1100, 1320];
	for (const [index, [frame, frequency]] of expected.entries()) {
		const previous = expected[index - 1]?.[0];
		expect(pcm.slice(previous === undefined ? 0 : previous + 1920, frame + 1).every(sample => sample === 0)).toBe(true);
		expect(pcm[frame + 1], `click onset at frame ${frame}`).toBeGreaterThan(.00001);
		const correlation = f => Math.abs(pcm.slice(frame, frame + 960).reduce((total, sample, offset) =>
			total + sample * Math.sin(2 * Math.PI * f * offset / 48_000), 0));
		for (const other of frequencies.filter(f => f !== frequency)) {
			expect(correlation(frequency), `click accent at frame ${frame}`).toBeGreaterThan(2 * correlation(other));
		}
	}
}

async function openSilentMetronomeProject(page, project, source) {
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: crypto.randomUUID() });
	let blob;
	try {
		const writer = await store.beginSourceWrite(source.storageKey, source);
		for (let offset = 0; offset < source.frameCount; offset += source.chunkFrames) {
			await writer.write([new Float32Array(Math.min(source.chunkFrames, source.frameCount - offset))]);
		}
		await writer.commit();
		blob = (await exportScapeProject(project, store)).blob;
	} finally { await store.close(); }
	const editor = await bootEditor(page, '/embed/en/');
	await editor.locator('[data-aup4-input]').setInputFiles({ name: 'Metronome.sscape', mimeType: 'application/zip', buffer: Buffer.from(await blob.arrayBuffer()) });
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	return editor;
}
