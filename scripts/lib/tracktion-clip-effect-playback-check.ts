/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { strToU8, zipSync } from 'fflate';
import type { Browser, Page } from 'playwright-core';

import { waveData, wavFixture } from '../../native/soundscaper-tracktion/tests/wave_fixture.ts';
import type { TracktionAudioBuffers } from '../../src/soundscaper/tracktion-audio-queue.ts';

type ObservedOutput = Window & {
	clipEffectAudio?: readonly AnalyserNode[];
	lastPlaybackQueue?: SharedArrayBuffer;
	lastRecordingQueue?: Int32Array;
};

const sourcePath = `media/${'a'.repeat(32)}.wav`;
const source = wavFixture(48_000);
const archive = Buffer.from(zipSync({
	'project.tracktionedit': strToU8(`<EDIT projectID="0/13b96c2" soundscaperProjectSampleRate="48000" alwaysUseRelativePaths="1">
		<TRANSPORT/>
		<TEMPOSEQUENCE><TEMPO startBeat="0.0" bpm="120.0"/><TIMESIG numerator="4" denominator="4" startBeat="0.0"/></TEMPOSEQUENCE>
		<MASTERVOLUME><PLUGIN type="volume" id="1001" enabled="1"/></MASTERVOLUME>
		<TRACK id="1003">
			<AUDIOCLIP source="${sourcePath}" name="Source" start="0.0" length="1.0" offset="0.0" id="1010" sync="0" elastiqueMode="0" proxyAllowed="1">
				<EFFECTS><EFFECT type="invert"/></EFFECTS>
			</AUDIOCLIP>
			<PLUGIN type="volume" id="1004" enabled="1"/>
			<OUTPUTDEVICES><DEVICE name="(default audio output)"/></OUTPUTDEVICES>
		</TRACK>
	</EDIT>`),
	[sourcePath]: source,
}));
const inverted = Buffer.from(waveData(source));
for (let offset = 0; offset < inverted.length; offset += 2) inverted.writeInt16LE(-inverted.readInt16LE(offset), offset);

async function menu(page: Page, section: 'File' | 'Playback and recording' | 'Editing tools', label: string): Promise<void> {
	const summary = page.getByText(section, { exact: true });
	if (await summary.locator('..').getAttribute('open') === null) await summary.click();
	await page.getByRole('button', { name: label, exact: true }).click();
}

async function observeOutput(page: Page): Promise<void> {
	await page.addInitScript(() => {
		const connect = AudioWorkletNode.prototype.connect;
		AudioWorkletNode.prototype.connect = function (this: AudioWorkletNode, destination: AudioNode | AudioParam, ...channels: number[]) {
			const connection: unknown = Reflect.apply(connect, this, [destination, ...channels]);
			const context = this.context;
			if (destination === context.destination) {
				const split = context.createChannelSplitter(2);
				const silent = context.createGain();
				silent.gain.value = 0;
				silent.connect(context.destination);
				Reflect.apply(connect, this, [split]);
				(window as ObservedOutput).clipEffectAudio = Array.from({ length: 2 }, (_, channel) => {
					const analyser = context.createAnalyser();
					analyser.fftSize = 256;
					split.connect(analyser, channel);
					analyser.connect(silent);
					return analyser;
				});
			}
			return connection;
		} as typeof connect;
	});
}

async function waitForStereo(page: Page, stereo: readonly [number, number]): Promise<void> {
	await page.waitForFunction((levels) => (window as ObservedOutput).clipEffectAudio?.every((analyser, channel) => {
		const samples = new Float32Array(analyser.fftSize);
		analyser.getFloatTimeDomainData(samples);
		return samples.filter((value) => Math.abs(value - levels[channel]) < 0.0001).length >= 192;
	}), stereo, { timeout: 4_000 });
}

export async function verifyTracktionLongSourceRestart(browser: Browser, site: URL): Promise<void> {
	const sampleRate = 192_000;
	const frames = sampleRate * 4;
	const longSource = wavFixture(frames);
	longSource.writeUInt32LE(sampleRate, 24);
	longSource.writeUInt32LE(sampleRate * 4, 28);
	for (let frame = 350_720; frame < frames; frame += 1) {
		longSource.writeInt16LE(9_216, 44 + frame * 4);
		longSource.writeInt16LE(6_144, 46 + frame * 4);
	}
	const longArchive = Buffer.from(zipSync({
		'project.tracktionedit': strToU8(`<EDIT projectID="0/13b96c2" soundscaperProjectSampleRate="${sampleRate}" alwaysUseRelativePaths="1">
			<TRACK id="1003">
				<AUDIOCLIP id="1010" name="Long source" source="${sourcePath}" start="0" length="4" offset="0" sync="0" />
				<PLUGIN type="volume" id="1004" enabled="1" />
			</TRACK>
		</EDIT>`),
		[sourcePath]: longSource,
	}));
	const page = await browser.newPage();
	try {
		await observeOutput(page);
		await page.goto(site.href);
		await page.getByRole('heading', { name: 'Soundscaper Tracktion', exact: true }).waitFor();
		await Promise.all([
			page.waitForEvent('filechooser').then((picker) => picker.setFiles({ name: 'Playback restart.zip', mimeType: 'application/zip', buffer: longArchive })),
			menu(page, 'File', 'Open project archive (ZIP)'),
		]);
		await page.getByText(`Long source (0–${frames})`, { exact: true }).waitFor();
		const status = page.getByRole('status');
		async function playFromStart(label: string): Promise<void> {
			await menu(page, 'Playback and recording', 'Play');
			await status.getByText('Playing', { exact: true }).waitFor({ timeout: 8_000 }).catch(async (cause: unknown) => {
				throw new Error(`Tracktion could not play the long source ${label}. ${(await page.getByRole('alert').allTextContents()).join(' ')}`, { cause });
			});
			await waitForStereo(page, [0.125, -0.0625]);
		}
		await playFromStart('initially');
		for (const jump of [false, true]) {
			await waitForStereo(page, [0.28125, 0.1875]);
			await menu(page, 'Playback and recording', 'Stop');
			await status.getByText('Stopped', { exact: true }).waitFor();
			if (jump) {
				await menu(page, 'Playback and recording', 'Jump to project start');
				await status.getByText('Stopped', { exact: true }).waitFor();
			}
			await playFromStart(jump ? 'after Stop and Jump' : 'after Stop');
		}
		await menu(page, 'Playback and recording', 'Stop');
		await status.getByText('Stopped', { exact: true }).waitFor();
		const [download] = await Promise.all([page.waitForEvent('download'), menu(page, 'File', 'Export mix (WAV)')]);
		assert.deepEqual(waveData(await readFile(await download.path())), waveData(longSource));
	} finally {
		await page.close();
	}
}

export async function verifyTracktionActiveJump(browser: Browser, site: URL): Promise<void> {
	const waveform = wavFixture(192_000);
	for (let frame = 48_000; frame < 192_000; frame += 1) {
		waveform.writeInt16LE(9_216, 44 + frame * 4);
		waveform.writeInt16LE(6_144, 46 + frame * 4);
	}
	const page = await browser.newPage();
	try {
		await observeOutput(page);
		await page.goto(site.href);
		await page.getByRole('heading', { name: 'Soundscaper Tracktion', exact: true }).waitFor();
		await Promise.all([
			page.waitForEvent('dialog').then((dialog) => dialog.accept('Jump during playback')),
			menu(page, 'File', 'New project'),
		]);
		await page.getByRole('heading', { name: 'Jump during playback', exact: true }).waitFor();
		await Promise.all([
			page.waitForEvent('filechooser').then((picker) => picker.setFiles({ name: 'Source.wav', mimeType: 'audio/wav', buffer: waveform })),
			menu(page, 'File', 'Import audio'),
		]);
		await page.getByText('Source (0–192000)', { exact: true }).waitFor();
		const status = page.getByRole('status');
		await menu(page, 'Playback and recording', 'Play');
		await status.getByText('Playing', { exact: true }).waitFor({ timeout: 8_000 });
		await waitForStereo(page, [0.125, -0.0625]);
		for (let jump = 0; jump < 2; jump += 1) {
			await waitForStereo(page, [0.28125, 0.1875]);
			await menu(page, 'Playback and recording', 'Jump to project start');
			await status.getByText('Playing', { exact: true }).waitFor({ timeout: 8_000 });
			await waitForStereo(page, [0.125, -0.0625]).catch((cause: unknown) => {
				throw new Error(`Active jump ${jump + 1} did not return to the opening stereo audio`, { cause });
			});
		}
		await menu(page, 'Playback and recording', 'Stop');
		await status.getByText('Stopped', { exact: true }).waitFor();
		const [download] = await Promise.all([page.waitForEvent('download'), menu(page, 'File', 'Export mix (WAV)')]);
		assert.deepEqual(waveData(await readFile(await download.path())), waveData(waveform));
	} finally {
		await page.close();
	}
}

async function simulateHostedCallbackLoadOnReplay(page: Page): Promise<void> {
	await page.route('**/tracktion/tracktion-project-worker.js', async (route) => {
		const response = await route.fetch();
		const worker = await response.text();
		await route.fulfill({ response, body: worker + `
{
	const onMessage = self.onmessage;
	let playCount = 0;
	let readPlayback;
	self.onmessage = (event) => {
		const { kind } = event.data.request;
		if (kind === 'play' && ++playCount === 2) {
			const runtime = self.Module;
			readPlayback = runtime._soundscaper_read_playback;
			const now = self.performance.now;
			runtime._soundscaper_read_playback = (...args) => {
				// Report an expensive callback without slowing playback or changing the graph clock.
				let elapsed = 0;
				Object.defineProperty(self.performance, 'now', {
					configurable: true,
					value: () => now.call(self.performance) + (elapsed += 5),
				});
				try { return readPlayback(...args); }
				finally { Reflect.deleteProperty(self.performance, 'now'); }
			};
		}
		if (kind === 'startRecording' && readPlayback) self.Module._soundscaper_read_playback = readPlayback;
		onMessage(event);
	};
}
` });
	});
}

export async function verifyTracktionPlaybackEnd(browser: Browser, site: URL): Promise<void> {
	const frames = 12_013;
	const partial = frames % 128;
	const waveform = wavFixture(frames);
	for (let frame = frames - partial; frame < frames; frame += 1) {
		waveform.writeInt16LE(9_216, 44 + frame * 4);
		waveform.writeInt16LE(6_144, 46 + frame * 4);
	}
	const page = await browser.newPage({ serviceWorkers: 'block' });
	try {
		await simulateHostedCallbackLoadOnReplay(page);
		await page.addInitScript(() => {
			const observed = window as ObservedOutput;
			window.AudioWorkletNode = class extends AudioWorkletNode {
				constructor(context: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
					super(context, name, options);
					const buffers = options?.processorOptions as TracktionAudioBuffers | undefined;
					if (buffers?.capture) observed.lastRecordingQueue = new Int32Array(buffers.capture, 0, 3);
					else observed.lastPlaybackQueue = buffers?.output;
				}
			};
		});
		await page.goto(site.href);
		await page.evaluate(() => {
			const devicePrototype = Object.getPrototypeOf(navigator.mediaDevices) as object;
			Object.defineProperty(devicePrototype, 'getUserMedia', { value: async () => {
				const context = new AudioContext({ sampleRate: 48_000 });
				const tone = context.createOscillator();
				const destination = context.createMediaStreamDestination();
				tone.connect(destination);
				tone.start();
				await context.resume();
				const [microphone] = destination.stream.getAudioTracks();
				if (!microphone) throw new Error('The Tracktion microphone fixture could not produce a MediaStream');
				const stop = microphone.stop.bind(microphone);
				microphone.stop = () => {
					stop();
					void context.close().catch(() => undefined);
				};
				return destination.stream;
			} });
		});
		await page.getByRole('heading', { name: 'Soundscaper Tracktion', exact: true }).waitFor();
		await Promise.all([
			page.waitForEvent('dialog').then((dialog) => dialog.accept('Playback end')),
			menu(page, 'File', 'New project'),
		]);
		await page.getByRole('heading', { name: 'Playback end', exact: true }).waitFor();
		await Promise.all([
			page.waitForEvent('filechooser').then((picker) => picker.setFiles({ name: 'Short source.wav', mimeType: 'audio/wav', buffer: waveform })),
			menu(page, 'File', 'Import audio'),
		]);
		await page.getByText(`Short source (0–${frames})`, { exact: true }).waitFor();
		const status = page.getByRole('status');
		for (let play = 0; play < 2; play += 1) {
			await page.evaluate(() => { (window as ObservedOutput).lastPlaybackQueue = undefined; });
			await menu(page, 'Playback and recording', 'Play');
			await page.waitForFunction((frames) => {
				const buffer = (window as ObservedOutput).lastPlaybackQueue;
				if (!buffer) return false;
				const cursors = new Int32Array(buffer, 0, 2);
				return Atomics.load(cursors, 0) === frames && Atomics.load(cursors, 1) === frames;
			}, frames, { timeout: 8_000 });
			await status.getByText('Stopped', { exact: true }).waitFor({ timeout: 4_000 });
			const output = await page.evaluate(({ frames, partial }) => {
				const buffer = (window as ObservedOutput).lastPlaybackQueue;
				if (!buffer) return null;
				const cursors = new Int32Array(buffer, 0, 2);
				const samples = new Float32Array(buffer, Int32Array.BYTES_PER_ELEMENT * cursors.length);
				const tail = Array.from({ length: partial }, (_, index) => {
					const offset = ((frames - partial + index) % (samples.length / 2)) * 2;
					return [samples[offset], samples[offset + 1]];
				});
				return { cursor: Array.from(cursors), tail };
			}, { frames, partial });
			assert.ok(output);
			assert.deepEqual(output.cursor, [frames, frames]);
			assert.deepEqual(output.tail, Array.from({ length: partial }, () => [0.28125, 0.1875]));
		}
		await menu(page, 'Playback and recording', 'Record onto the active track');
		await status.getByText('Recording', { exact: true }).waitFor();
		await page.waitForFunction((frames) => {
			const queue = (window as ObservedOutput).lastRecordingQueue;
			return queue && Atomics.load(queue, 0) >= frames;
		}, frames + 2_048, { timeout: 4_000 });
		await menu(page, 'Playback and recording', 'Stop');
		await status.getByText('Recording added to the track', { exact: true }).waitFor();
		await page.getByText('2 clips', { exact: true }).waitFor();
		await menu(page, 'Editing tools', 'Undo');
		await page.getByText('1 clip', { exact: true }).waitFor();
		const [download] = await Promise.all([page.waitForEvent('download'), menu(page, 'File', 'Export mix (WAV)')]);
		assert.deepEqual(waveData(await readFile(await download.path())), waveData(waveform));
	} finally {
		await page.close();
	}
}

export async function verifyTracktionPasteDuringPlayback(page: Page, start: number): Promise<void> {
	const frames = 480_000;
	await Promise.all([
		page.waitForEvent('filechooser').then((picker) => picker.setFiles({
			name: 'Playback witness.wav', mimeType: 'audio/wav', buffer: wavFixture(frames),
		})),
		menu(page, 'File', 'Import audio'),
	]);
	const witness = page.getByText(`Playback witness (${start}–${start + frames})`, { exact: true });
	await witness.waitFor();
	await menu(page, 'Playback and recording', 'Play');
	const status = page.getByRole('status');
	await status.getByText('Playing', { exact: true }).waitFor();
	await page.evaluate(() => new Promise<void>((resolve) => {
		requestAnimationFrame(() => { requestAnimationFrame(() => resolve()); });
	}));
	await menu(page, 'Editing tools', 'Paste');
	const dialog = page.getByRole('dialog', { name: 'Paste' });
	assert.ok(Number(await dialog.getByRole('spinbutton', { name: 'Start frame' }).inputValue()) > 0);
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await menu(page, 'Playback and recording', 'Stop');
	await status.getByText('Stopped', { exact: true }).waitFor();
	await menu(page, 'Editing tools', 'Undo');
	await witness.waitFor({ state: 'detached' });
}

/** Verify the normal Play command delivers the authored stereo effect audio. */
export async function verifyTracktionClipEffectPlayback(browser: Browser, site: URL): Promise<void> {
	for (const exportFirst of [false, true]) {
		const page = await browser.newPage();
		try {
			await observeOutput(page);
			await page.goto(site.href);
			await page.getByRole('heading', { name: 'Soundscaper Tracktion', exact: true }).waitFor();
			const choose = page.waitForEvent('filechooser').then((picker) => picker.setFiles({
				name: 'Clip effect.zip', mimeType: 'application/zip', buffer: archive,
			}));
			await Promise.all([choose, menu(page, 'File', 'Open project archive (ZIP)')]);
			await page.getByText('Source (0–48000)', { exact: true }).waitFor();
			if (exportFirst) {
				const [download] = await Promise.all([page.waitForEvent('download'), menu(page, 'File', 'Export mix (WAV)')]);
				assert.deepEqual(waveData(await readFile(await download.path())), inverted);
			}
			assert.equal(await page.evaluate(() => (window as ObservedOutput).clipEffectAudio === undefined), true);
			await menu(page, 'Playback and recording', 'Play');
			await page.getByRole('status').filter({ hasText: /^Playing$/u }).waitFor({ timeout: 8_000 }).catch(async (cause: unknown) => {
				const errors = await page.getByRole('alert').allTextContents();
				throw new Error(`Clip effect playback failed ${exportFirst ? 'after WAV export' : 'on first Play'}. ${errors.join(' ')}`, { cause });
			});
			await waitForStereo(page, [-0.125, 0.0625]);
			await menu(page, 'Playback and recording', 'Stop');
			await page.getByRole('status').filter({ hasText: /^Stopped$/u }).waitFor();
		} finally {
			await page.close();
		}
	}
	await verifyTracktionLongSourceRestart(browser, site);
	await verifyTracktionActiveJump(browser, site);
	await verifyTracktionPlaybackEnd(browser, site);
}
