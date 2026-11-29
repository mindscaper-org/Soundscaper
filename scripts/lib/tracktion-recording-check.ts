/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import type { Page } from 'playwright-core';
import { legacySoundscaperArchive } from '../../native/soundscaper-tracktion/tests/legacy_project_fixture.ts';

type RecordingTestWindow = Window & { tracktionRecordingTest?: { chunks: number; peak: number; browserRequests: number } };
type OverdubTestWindow = Window & { tracktionOverdubTest?: {
	output: { context: BaseAudioContext; gate: BigInt64Array; analyser: AnalyserNode }[];
	capture?: BaseAudioContext;
	start?: number;
	resume?: number;
	lastCapturedFrame?: number;
} };

export async function verifyTracktionDesktopRecording(page: Page): Promise<void> {
	const editor = page.locator('#kw-audio-editor-design-system[data-audio-editor-bound="true"]');
	await editor.and(page.locator('[data-editor-ready="true"]:not([data-project-activation-pending])')).waitFor();
	await page.evaluate(() => {
		const samples = { chunks: 0, peak: 0, browserRequests: 0 };
		(window as RecordingTestWindow).tracktionRecordingTest = samples;
		Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true,
			value: new Proxy(navigator.mediaDevices.getUserMedia, { apply() {
				samples.browserRequests++;
				return Promise.reject(new Error('The native recording test supplies its microphone through Tracktion.'));
			} }),
		});
		window.AudioWorkletNode = new Proxy(window.AudioWorkletNode, {
			construct(target, args) {
				const node = Reflect.construct(target, args) as AudioWorkletNode;
				if (args[1] !== 'kw-audio-recorder') return node;
				node.port.addEventListener('message', ({ data }) => {
					if (data?.type !== 'audio-chunk') return;
					samples.chunks++;
					for (const channel of data.channels as Float32Array[]) {
						for (const sample of channel) samples.peak = Math.max(samples.peak, Math.abs(sample));
					}
				});
				node.port.start();
				return node;
			},
		});
	});
	const record = editor.locator('[data-transport="record"] .kw-audio-editor__split-button-main button');
	await record.click();
	const running = record.and(page.getByRole('button', { name: 'Pause recording', exact: true }));
	const failure = editor.locator('[data-editor-status][data-state="error"]');
	await running.or(failure).first().waitFor({ timeout: 12_000 });
	assert.deepEqual(await failure.allTextContents(), []);
	await editor.locator('[data-clip-id^="recording-preview-"]').waitFor();
	await page.waitForFunction(() => {
		const result = (window as RecordingTestWindow).tracktionRecordingTest;
		return result && result.chunks >= 2 && result.peak > 0.03;
	}, undefined, { timeout: 10_000 });
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();
	await editor.and(page.locator('[data-clip-count="1"]')).waitFor();
	await editor.locator('[data-save-state][data-state="saved"]').waitFor();
	const result = await page.evaluate(() => (window as RecordingTestWindow).tracktionRecordingTest);
	assert.equal(result?.browserRequests, 0, 'Desktop recording should receive its audio from the native Tracktion input.');
	await editor.getByRole('menuitem', { name: 'Edit', exact: true }).press('Enter');
	await page.getByRole('menu', { name: 'Edit', exact: true }).getByRole('menuitem', { name: /^Undo(?:\s|$)/u }).first().click();
	await editor.and(page.locator('[data-clip-count="0"]')).waitFor();
	await editor.getByRole('menuitem', { name: 'Edit', exact: true }).press('Enter');
	await page.getByRole('menu', { name: 'Edit', exact: true }).getByRole('menuitem', { name: /^Redo(?:\s|$)/u }).first().click();
	await editor.and(page.locator('[data-clip-count="1"]')).waitFor();
}

export async function verifyTracktionDesktopOverdub(page: Page): Promise<void> {
	const editor = page.locator('#kw-audio-editor-design-system[data-audio-editor-bound="true"]');
	const archive = await legacySoundscaperArchive({ automation: 'hold', durationFrames: 576_000 });
	await editor.locator('[data-aup4-input]').setInputFiles({ name: 'Backing track.sscape', mimeType: 'application/zip',
		buffer: Buffer.from(await archive.arrayBuffer()) });
	await editor.getByText('<Lead>', { exact: true }).first().waitFor();
	await editor.and(page.locator(':not([data-project-activation-pending])')).waitFor();
	await page.evaluate(() => {
		const state: NonNullable<OverdubTestWindow['tracktionOverdubTest']> = { output: [] };
		(window as OverdubTestWindow).tracktionOverdubTest = state;
		window.AudioWorkletNode = new Proxy(window.AudioWorkletNode, {
			construct(target, args) {
				const node = Reflect.construct(target, args) as AudioWorkletNode;
				const gate: unknown = args[2]?.processorOptions?.startFrame;
				if (args[1] === 'soundscaper-tracktion-output' && gate instanceof SharedArrayBuffer) {
					const analyser = node.context.createAnalyser();
					node.connect(analyser);
					state.output.push({ context: node.context, gate: new BigInt64Array(gate), analyser });
				}
				if (args[1] === 'kw-audio-recorder') {
					state.capture = node.context;
					node.port.addEventListener('message', ({ data }) => {
						if (data?.type === 'started' || data?.type === 'rescheduled') state.start = data.startFrame;
						if (data?.type === 'resumed') state.resume = data.frame;
						if (data?.type === 'audio-chunk') state.lastCapturedFrame = data.frameStart + data.frames;
					});
					node.port.start();
				}
				return node;
			},
		});
	});
	const play = editor.getByRole('button', { name: 'Play', exact: true });
	const stop = editor.getByRole('button', { name: 'Stop', exact: true });
	const playhead = editor.getByRole('slider', { name: 'Playhead', exact: true });
	const idle = editor.and(page.locator(':not([data-project-activation-pending]):not([data-edit-block-reason="recording"])'));
	await play.click();
	await editor.getByRole('button', { name: 'Pause', exact: true }).waitFor();
	await page.waitForFunction(() => Number(document.querySelector('[data-playhead]')?.getAttribute('aria-valuenow')) > 0);
	await stop.click();
	await play.waitFor();
	await idle.waitFor();
	const record = editor.locator('[data-transport="record"] .kw-audio-editor__split-button-main button');
	for (const phase of [0, 1]) {
		await record.click();
		await record.and(page.getByRole('button', { name: 'Pause recording', exact: true })).waitFor({ timeout: 10_000 }).catch(async (cause: unknown) => {
			const status = await editor.locator('[data-editor-status]').allTextContents();
			const controls = (await page.locator('body').ariaSnapshot()).split('\n').filter(line => /record|dialog|alert/iu.test(line));
			const clock = await page.evaluate(() => {
				const state = (window as OverdubTestWindow).tracktionOverdubTest;
				return state && { output: state.output.map(({ gate }) => Number(Atomics.load(gate, 0))),
					start: state.start, resume: state.resume, last: state.lastCapturedFrame };
			});
			throw new Error(`Desktop overdub phase ${phase} did not start. ${status.join(' ')} ${JSON.stringify(clock)}\n${controls.join('\n')}`, { cause });
		});
		await page.waitForFunction((index) => {
			const state = (window as OverdubTestWindow).tracktionOverdubTest;
			const output = state?.output[index];
			const captureFrame = index === 0 ? state?.start : state?.resume;
			if (!output || output.context !== state?.capture || Number(Atomics.load(output.gate, 0)) !== captureFrame) return false;
			if (captureFrame === undefined || (state.lastCapturedFrame ?? 0) < captureFrame + 4_096) return false;
			const samples = new Float32Array(output.analyser.fftSize);
			output.analyser.getFloatTimeDomainData(samples);
			return samples.some(sample => Math.abs(sample) > .035);
		}, phase, { timeout: 10_000 });
		if (phase === 0) {
			await record.click();
			await record.and(page.getByRole('button', { name: 'Resume recording', exact: true })).waitFor();
		}
	}
	await stop.click();
	await editor.and(page.locator('[data-clip-count="3"]')).waitFor({ timeout: 10_000 }).catch(async (cause: unknown) => {
		const clips = await editor.getAttribute('data-clip-count');
		const status = await editor.locator('[data-editor-status]').allTextContents();
		throw new Error(`The desktop overdub ended with ${clips} clips and status ${status.join(' ')}`, { cause });
	});
	await record.and(page.locator('[aria-pressed="false"]')).waitFor();
	await editor.locator('[data-save-state][data-state="saved"]').waitFor();
	await idle.waitFor();
	await playhead.press('Home');
	await play.click();
	await editor.getByRole('button', { name: 'Pause', exact: true }).waitFor();
	await page.waitForFunction(() => Number(document.querySelector('[data-playhead]')?.getAttribute('aria-valuenow')) > 0);
	await stop.click();
}
