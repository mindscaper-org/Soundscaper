/* SPDX-License-Identifier: AGPL-3.0-only */
import { expect, test } from './audio-editor-test-fixtures.js';
import { selectMidiOption } from './audio-editor-midi-controls.js';
import { bootEditor, chooseNestedCommandAction, importFiles } from './audio-editor-test-helpers.js';
import { writeMidiFile } from '../../src/common/editor/midi-file.ts';

async function observePianoAuditions(page) {
	await page.addInitScript(() => {
		globalThis.__tracktionAuditions = [];
		const postMessage = Worker.prototype.postMessage;
		Worker.prototype.postMessage = function (message, ...args) {
			if (message?.request?.kind === 'renderMidiAudition') {
				const { pitch, waveform } = message.request;
				const observe = ({ data }) => {
					if (data.id !== message.id) return;
					this.removeEventListener('message', observe);
					if (!data.error && data.output instanceof ArrayBuffer) globalThis.__tracktionAuditions.push({ pitch, waveform });
				};
				this.addEventListener('message', observe);
			}
			return Reflect.apply(postMessage, this, [message, ...args]);
		};
	});
}

for (const waitForPublication of [true, false]) test(`a note preview uses the requested pitch after PCM publication (wait:${waitForPublication})`, async ({ page }) => {
	await observePianoAuditions(page);
	await page.addInitScript(() => { globalThis.__holdMidiWrite = false; globalThis.__midiWriteEntered = false; globalThis.__previewVoices = []; globalThis.__midiEditPublished = false; });
	await page.route(/\/midi-service-[^/]+\.js$/u, async route => {
		const response = await route.fetch(), body = await response.text();
		const factory = body.match(/([\w$]+)\s+as\s+createMidiService/u);
		expect(factory).not.toBeNull();
		const observed = body.replace(factory[0], 'observedMidiFactory as createMidiService') + `
const observedMidiFactory=(dependencies)=>{const service=${factory[1]}({...dependencies,store:{
	deleteSource:(...args)=>dependencies.store.deleteSource(...args),
	async beginSourceWrite(...args){const writer=await dependencies.store.beginSourceWrite(...args);return {
		write:async(...channels)=>{if(globalThis.__holdMidiWrite){globalThis.__holdMidiWrite=false;globalThis.__midiWriteEntered=true;await new Promise(resolve=>{globalThis.__releaseMidiWrite=resolve;});}return writer.write(...channels);},
		commit:(...args)=>writer.commit(...args),abort:(...args)=>writer.abort(...args)
	};}
}});return {...service,async updateNotes(...args){const result=await service.updateNotes(...args);globalThis.__midiEditPublished=true;return result;}};};`;
		await route.fulfill({ response, body: observed });
	});
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await importFiles(editor, [{ name: 'Preview.mid', mimeType: 'audio/midi', buffer: Buffer.from('4d546864000000060000000101e04d54726b0000001400ff510307a12000903c648360803c0000ff2f00', 'hex') }]);
	await chooseNestedCommandAction(page, editor, 'Window', ['Piano roll (beta)']);
	const panel = editor.getByLabel('Piano roll (beta)', { exact: true });
	const selected = panel.getByRole('combobox', { name: 'Selected note', exact: true });
	await selectMidiOption(page, selected, 1);
	const pitch = panel.getByRole('spinbutton', { name: 'Pitch (MIDI number)', exact: true });
	await expect(pitch).toHaveValue('60');
	await page.evaluate(() => {
		const start = AudioBufferSourceNode.prototype.start;
		AudioBufferSourceNode.prototype.start = function (...args) {
			const buffer = this.buffer;
			if (buffer?.length === Math.round(this.context.sampleRate * .35)) {
				const pcm = buffer.getChannelData(0), crossings = [];
				let sum = 0, length = 0;
				for (let frame = Math.round(buffer.sampleRate * .05); frame < Math.round(buffer.sampleRate * .25); frame++) {
					if (pcm[frame - 1] < 0 && pcm[frame] >= 0) crossings.push(frame);
					sum += pcm[frame] * pcm[frame]; length++;
				}
				globalThis.__previewVoices.push({ frequency: (crossings.length - 1) * buffer.sampleRate / (crossings.at(-1) - crossings[0]),
					rms: Math.sqrt(sum / length), context: this.context.state });
			}
			return Reflect.apply(start, this, args);
		};
		globalThis.__holdMidiWrite = true; globalThis.__midiEditPublished = false;
	});
	try {
		await pitch.focus(); await pitch.press('ControlOrMeta+a'); await pitch.pressSequentially('67');
		await pitch.press('Enter');
		if (waitForPublication) {
			await expect.poll(() => page.evaluate(() => globalThis.__midiWriteEntered)).toBe(true);
			await page.evaluate(() => globalThis.__releaseMidiWrite());
			await expect.poll(() => page.evaluate(() => globalThis.__midiEditPublished)).toBe(true);
			await expect(selected).toContainText('67');
		}
		if (!waitForPublication) {
			await expect.poll(() => page.evaluate(() => globalThis.__midiWriteEntered)).toBe(true);
			await expect.poll(() => page.evaluate(() => globalThis.__previewVoices.length)).toBe(1);
			expect(await page.evaluate(() => globalThis.__midiEditPublished)).toBe(false);
			await page.evaluate(() => globalThis.__releaseMidiWrite());
			await expect.poll(() => page.evaluate(() => globalThis.__midiEditPublished)).toBe(true);
			await expect(selected).toContainText('67');
		}
		await expect.poll(() => page.evaluate(() => globalThis.__previewVoices.length)).toBe(1);
		const voice = await page.evaluate(() => globalThis.__previewVoices[0]);
		expect(voice.context).toBe('running'); expect(voice.rms).toBeGreaterThan(.01);
		expect(voice.frequency).toBeCloseTo(440 * 2 ** ((67 - 69) / 12), 0);
		expect(await page.evaluate(() => globalThis.__tracktionAuditions)).toEqual([{ pitch: 67, waveform: 'triangle' }]);
	} finally { await page.evaluate(() => globalThis.__releaseMidiWrite?.()); }
});

test('a Tracktion piano key follows authored pan while the timeline keeps playing', async ({ page }) => {
	await observePianoAuditions(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	const sampleRate = 48_000, durationFrames = sampleRate * 15;
	const bytes = writeMidiFile({ sampleRate, tempos: [], signatures: [], tracks: [{ name: 'Right panned', durationFrames,
		notes: [{ id: 'held', channel: 0, pitch: 64, velocity: 100, startFrame: 0, durationFrames }],
		events: [{ frame: 0, status: 0xb0, data: [10, 127] }],
	}] });
	await importFiles(editor, [{ name: 'Right panned.mid', mimeType: 'audio/midi', buffer: Buffer.from(bytes) }]);
	await chooseNestedCommandAction(page, editor, 'Window', ['Piano roll (beta)']);
	await page.evaluate(() => {
		const start = AudioBufferSourceNode.prototype.start;
		globalThis.__pianoDeviceSamples = [];
		AudioBufferSourceNode.prototype.start = function (...args) {
			if (this.buffer?.numberOfChannels === 2 && this.buffer.length === Math.round(this.context.sampleRate * .35)) {
				globalThis.__pianoDeviceSamples.push([0, 1].map(channel => Math.max(...this.buffer.getChannelData(channel).map(Math.abs))));
			}
			return Reflect.apply(start, this, args);
		};
	});
	const playhead = editor.getByRole('slider', { name: 'Playhead', exact: true });
	const cursor = async () => Number(await playhead.getAttribute('aria-valuenow'));
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect(editor.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
	await expect.poll(cursor).toBeGreaterThan(0);
	const before = await cursor();
	const panel = editor.getByLabel('Piano roll (beta)', { exact: true });
	await panel.getByRole('button', { name: 'C4', exact: true }).click({ timeout: 5000 });
	await expect.poll(() => page.evaluate(() => globalThis.__pianoDeviceSamples[0]?.[1] ?? 0)).toBeGreaterThan(.01);
	expect(await page.evaluate(() => globalThis.__pianoDeviceSamples[0][0])).toBe(0);
	expect(await page.evaluate(() => globalThis.__tracktionAuditions)).toEqual([{ pitch: 60, waveform: 'triangle' }]);
	await expect(editor.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
	await expect.poll(cursor).toBeGreaterThan(before);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();
});
