/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { TracktionWebAudio } from '../src/soundscaper/tracktion-web-audio.ts';
import { deferred, remainsPending } from './helpers/async-test-control.ts';

function replaceBrowserGlobal(context: TestContext, key: string, value: unknown): void {
	const previous = Object.getOwnPropertyDescriptor(globalThis, key);
	Object.defineProperty(globalThis, key, { configurable: true, value });
	context.after(() => {
		if (previous) Object.defineProperty(globalThis, key, previous);
		else Reflect.deleteProperty(globalThis, key);
	});
}

test('a high-rate output queue keeps the context latency when restarting after Stop', async (context) => {
	let latency = 0.24;
	class BrowserAudioContext {
		readonly sampleRate = 192_000;
		readonly audioWorklet = { addModule: () => Promise.resolve() };
		state: AudioContextState = 'suspended';
		get outputLatency(): number { return latency; }
		resume(): Promise<void> { this.state = 'running'; return Promise.resolve(); }
		suspend(): Promise<void> { this.state = 'suspended'; latency = 0; return Promise.resolve(); }
		close(): Promise<void> { this.state = 'closed'; return Promise.resolve(); }
	}
	replaceBrowserGlobal(context, 'AudioContext', BrowserAudioContext);
	const audio = new TracktionWebAudio();
	await audio.prepare(192_000);
	assert.equal(audio.outputBuffer().byteLength, 8 + 32_768 * 8);
	await audio.stop();
	await audio.prepare(192_000);
	assert.equal(audio.outputBuffer().byteLength, 8 + 32_768 * 8);
	await audio.close();
	await audio.prepare(192_000);
	assert.equal(audio.outputBuffer().byteLength, 8 + 8_192 * 8);
	await audio.close();
});

for (const replaced of [false, true]) test(`natural playback waits for device output and ignores a replaced node (${replaced})`, async (context) => {
	context.mock.timers.enable({ apis: ['setTimeout'] });
	let suspensions = 0;
	class BrowserAudioContext {
		readonly sampleRate = 48_000;
		readonly baseLatency = 0.02;
		readonly outputLatency = 0.05;
		readonly destination = {};
		readonly audioWorklet = { addModule: () => Promise.resolve() };
		state: AudioContextState = 'running';
		resume(): Promise<void> { return Promise.resolve(); }
		suspend(): Promise<void> { suspensions += 1; return Promise.resolve(); }
		close(): Promise<void> { return Promise.resolve(); }
	}
	class BrowserOutputNode {
		readonly port = { close() {} };
		connect(): void {}
		disconnect(): void {}
	}
	replaceBrowserGlobal(context, 'AudioContext', BrowserAudioContext);
	replaceBrowserGlobal(context, 'AudioWorkletNode', BrowserOutputNode);
	const audio = new TracktionWebAudio();
	await audio.prepare(48_000);
	audio.connect({ output: audio.outputBuffer() });
	const completing = audio.finishPlayback();
	context.mock.timers.tick(72);
	assert.equal(audio.playing, true);
	assert.equal(suspensions, 0);
	if (replaced) audio.connect({ output: audio.outputBuffer() });
	context.mock.timers.tick(1);
	assert.equal(await completing, !replaced);
	assert.equal(audio.playing, replaced);
	assert.equal(suspensions, replaced ? 0 : 1);
	await audio.close();
});

test('a stalled browser audio startup expires for all callers and can retry', async (context) => {
	context.mock.timers.enable({ apis: ['setTimeout'] });
	const firstModule = deferred<void>();
	const firstClose = deferred<void>();
	const closed: number[] = [];
	const modules: string[] = [];
	let created = 0;
	class BrowserAudioContext {
		readonly number = ++created;
		readonly sampleRate = 48_000;
		readonly audioWorklet = { addModule: (url: string) => {
			modules.push(url);
			return this.number === 1 ? firstModule.promise : Promise.resolve();
		} };
		resume(): Promise<void> { return Promise.resolve(); }
		close(): Promise<void> {
			closed.push(this.number);
			return this.number === 1 ? firstClose.promise : Promise.resolve();
		}
	}
	replaceBrowserGlobal(context, 'AudioContext', BrowserAudioContext);
	const audio = new TracktionWebAudio();
	const initializing = Promise.all([
		assert.rejects(audio.prepare(48_000), /audio.*timed out/iu),
		assert.rejects(audio.prepare(48_000), /audio.*timed out/iu),
	]);
	context.mock.timers.tick(9_999);
	assert.equal(await remainsPending(initializing), true);
	context.mock.timers.tick(1);
	assert.equal(await remainsPending(initializing), false);
	await initializing;
	assert.deepEqual(closed, [1]);

	await audio.prepare(48_000);
	assert.equal(created, 2);
	assert.equal(modules[0], '/tracktion/tracktion-audio-worklet.js');
	assert.match(modules[1], /^\/tracktion\/tracktion-audio-worklet\.js\?retry=[a-f0-9-]{36}$/u);
	assert.ok(audio.outputBuffer().byteLength > 0);
	firstModule.reject(new Error('The old module request eventually failed'));
	firstClose.reject(new Error('The old output context was already retired'));
	await audio.close();
	assert.deepEqual(closed, [1, 2]);
});

test('an audio worklet rejected by the browser retries with a fresh module URL', async (context) => {
	const failure = new DOMException('Failed to load worklet module script', 'AbortError');
	const modules: string[] = [];
	const closed: number[] = [];
	let created = 0;
	class BrowserAudioContext {
		readonly number = ++created;
		readonly sampleRate = 48_000;
		readonly audioWorklet = { addModule: (url: string) => {
			modules.push(url);
			return this.number === 1 ? Promise.reject(failure) : Promise.resolve();
		} };
		resume(): Promise<void> { return Promise.resolve(); }
		close(): Promise<void> { closed.push(this.number); return Promise.resolve(); }
	}
	replaceBrowserGlobal(context, 'AudioContext', BrowserAudioContext);
	const audio = new TracktionWebAudio();
	await assert.rejects(audio.prepare(48_000), (error) => error === failure);
	assert.deepEqual(closed, [1]);
	await audio.prepare(48_000);
	assert.equal(modules[0], '/tracktion/tracktion-audio-worklet.js');
	assert.match(modules[1], /^\/tracktion\/tracktion-audio-worklet\.js\?retry=[a-f0-9-]{36}$/u);
	assert.ok(audio.outputBuffer().byteLength > 0);
	await audio.close();
	assert.deepEqual(closed, [1, 2]);
});

for (const initiallyLive of [true, false]) test(`recording releases browser startup when the microphone is lost (initially live: ${initiallyLive})`, async (context) => {
	context.mock.timers.enable({ apis: ['setTimeout'] });
	const firstModule = deferred<void>();
	const granted = deferred<void>();
	const modules: string[] = [];
	let closed = 0;
	let microphoneStopped = 0;
	const track = Object.assign(new EventTarget(), {
		readyState: initiallyLive ? 'live' : 'ended',
		stop() { this.readyState = 'ended'; microphoneStopped += 1; },
	});
	const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
	class BrowserAudioContext {
		readonly sampleRate = 48_000;
		readonly audioWorklet = { addModule: (url: string) => {
			modules.push(url);
			return modules.length === 1 ? firstModule.promise : Promise.resolve();
		} };
		resume(): Promise<void> { return Promise.resolve(); }
		close(): Promise<void> { closed += 1; return Promise.resolve(); }
	}
	replaceBrowserGlobal(context, 'AudioContext', BrowserAudioContext);
	replaceBrowserGlobal(context, 'navigator', { mediaDevices: { getUserMedia: async () => { granted.resolve(); return stream; } } });

	const audio = new TracktionWebAudio();
	const initializing = assert.rejects(audio.microphoneBuffers(48_000), /microphone disconnected/u);
	await granted.promise;
	if (initiallyLive) {
		assert.equal(await remainsPending(initializing), true);
		track.readyState = 'ended';
		track.dispatchEvent(new Event('ended'));
	}
	assert.equal(await remainsPending(initializing), false);
	await initializing;
	assert.equal(microphoneStopped, 1);
	assert.equal(closed, 1);

	await audio.prepare(48_000);
	assert.match(modules[1], /^\/tracktion\/tracktion-audio-worklet\.js\?retry=[a-f0-9-]{36}$/u);
	firstModule.reject(new Error('The retired browser worklet eventually failed'));
	assert.ok(audio.outputBuffer().byteLength > 0);
	await audio.close();
	assert.equal(closed, 2);
});

test('recording reports a denied microphone while its new output context is still starting', async (context) => {
	context.mock.timers.enable({ apis: ['setTimeout'] });
	const firstModule = deferred<void>();
	const modules: string[] = [];
	const denied = new DOMException('Permission denied', 'NotAllowedError');
	let closed = 0;
	class BrowserAudioContext {
		readonly sampleRate = 48_000;
		readonly audioWorklet = { addModule: (url: string) => {
			modules.push(url);
			return modules.length === 1 ? firstModule.promise : Promise.resolve();
		} };
		resume(): Promise<void> { return Promise.resolve(); }
		close(): Promise<void> { closed += 1; return Promise.resolve(); }
	}
	replaceBrowserGlobal(context, 'AudioContext', BrowserAudioContext);
	replaceBrowserGlobal(context, 'navigator', { mediaDevices: { getUserMedia: () => Promise.reject(denied) } });

	const audio = new TracktionWebAudio();
	const initializing = assert.rejects(audio.microphoneBuffers(48_000), (error) => error === denied);
	assert.equal(await remainsPending(initializing), false);
	await initializing;
	assert.equal(closed, 1);

	await audio.prepare(48_000);
	assert.match(modules[1], /^\/tracktion\/tracktion-audio-worklet\.js\?retry=[a-f0-9-]{36}$/u);
	firstModule.reject(new Error('The denied recording’s old worklet eventually failed'));
	assert.ok(audio.outputBuffer().byteLength > 0);
	await audio.close();
	assert.equal(closed, 2);
});

test('recording reports a denied microphone while a previously used output is resuming', async (context) => {
	context.mock.timers.enable({ apis: ['setTimeout'] });
	const oldResume = deferred<void>();
	const oldClose = deferred<void>();
	const denied = new DOMException('Permission denied', 'NotAllowedError');
	const modules: string[] = [];
	const closed: number[] = [];
	let created = 0;
	let inputAttempts = 0;
	let stops = 0;
	const track = Object.assign(new EventTarget(), { readyState: 'live', stop: () => { stops += 1; } });
	const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
	class BrowserAudioContext {
		readonly number = ++created;
		readonly sampleRate = 48_000;
		readonly audioWorklet = { addModule: (url: string) => { modules.push(url); return Promise.resolve(); } };
		state: AudioContextState = 'suspended';
		resume(): Promise<void> {
			if (this.number === 1 && this.wasSuspended) return oldResume.promise;
			this.state = 'running';
			return Promise.resolve();
		}
		wasSuspended = false;
		suspend(): Promise<void> {
			this.wasSuspended = true;
			this.state = 'suspended';
			return Promise.resolve();
		}
		createMediaStreamSource() { return { disconnect() {} }; }
		close(): Promise<void> {
			closed.push(this.number);
			return this.number === 1 ? oldClose.promise : Promise.resolve();
		}
	}
	replaceBrowserGlobal(context, 'AudioContext', BrowserAudioContext);
	replaceBrowserGlobal(context, 'navigator', { mediaDevices: {
		getUserMedia: () => ++inputAttempts === 1 ? Promise.reject(denied) : Promise.resolve(stream),
	} });

	const audio = new TracktionWebAudio();
	await audio.prepare(48_000);
	await audio.stop();
	const recording = assert.rejects(audio.microphoneBuffers(48_000), (error) => error === denied);
	assert.equal(await remainsPending(recording), false);
	await recording;
	assert.deepEqual(closed, [1]);
	assert.throws(() => audio.outputBuffer(), /Prepare the browser audio output/u);

	assert.ok((await audio.microphoneBuffers(48_000)).capture);
	assert.deepEqual(modules, Array<string>(2).fill('/tracktion/tracktion-audio-worklet.js'));
	oldResume.reject(new Error('The interrupted output eventually rejected resume'));
	oldClose.reject(new Error('The interrupted output eventually rejected close'));
	assert.ok(audio.outputBuffer().byteLength > 0);
	assert.equal(stops, 0);
	await audio.close();
	assert.deepEqual(closed, [1, 2]);
	assert.equal(stops, 1);
});

test('a stalled warm audio resume expires once for all callers and can retry', async (context) => {
	context.mock.timers.enable({ apis: ['setTimeout'] });
	const lateResume = deferred<void>();
	const closed: number[] = [];
	let created = 0;
	let resumes = 0;
	let workletLoads = 0;
	class BrowserAudioContext {
		readonly number = ++created;
		readonly sampleRate = 48_000;
		readonly audioWorklet = { addModule: () => { workletLoads += 1; return Promise.resolve(); } };
		state: AudioContextState = 'suspended';
		resume(): Promise<void> {
			resumes += 1;
			if (this.number === 1 && this.wasSuspended) return lateResume.promise;
			this.state = 'running';
			return Promise.resolve();
		}
		wasSuspended = false;
		suspend(): Promise<void> {
			this.wasSuspended = true;
			this.state = 'suspended';
			return Promise.resolve();
		}
		close(): Promise<void> { closed.push(this.number); return Promise.resolve(); }
	}
	replaceBrowserGlobal(context, 'AudioContext', BrowserAudioContext);

	const audio = new TracktionWebAudio();
	await audio.prepare(48_000);
	await audio.stop();
	const warming = Promise.all([
		assert.rejects(audio.prepare(48_000), /audio.*timed out/iu),
		assert.rejects(audio.prepare(48_000), /audio.*timed out/iu),
	]);
	context.mock.timers.tick(9_999);
	assert.equal(await remainsPending(warming), true);
	context.mock.timers.tick(1);
	assert.equal(await remainsPending(warming), false);
	await warming;
	assert.equal(resumes, 2);
	assert.equal(workletLoads, 1);
	assert.deepEqual(closed, [1]);

	await audio.prepare(48_000);
	lateResume.resolve();
	assert.equal(workletLoads, 2);
	assert.ok(audio.outputBuffer().byteLength > 0);
	await audio.close();
	assert.deepEqual(closed, [1, 2]);
});

test('recording reports failed output while permission is pending and stops a later unused microphone', async (context) => {
	context.mock.timers.enable({ apis: ['setTimeout'] });
	const firstModule = deferred<void>();
	const outputFailure = new DOMException('The audio worklet could not be loaded', 'AbortError');
	const lateStopped = deferred<void>();
	const lateTrack = { stop: () => { lateStopped.resolve(); } };
	const firstInput = deferred<{ getTracks(): readonly (typeof lateTrack)[] }>();
	let retryStops = 0;
	const retryTrack = Object.assign(new EventTarget(), { readyState: 'live', stop: () => { retryStops += 1; } });
	const retryInput = { getAudioTracks: () => [retryTrack], getTracks: () => [retryTrack] };
	let inputs = 0;
	let contexts = 0;
	let closed = 0;
	class BrowserAudioContext {
		readonly number = ++contexts;
		readonly sampleRate = 48_000;
		readonly audioWorklet = { addModule: () => this.number === 1 ? firstModule.promise : Promise.resolve() };
		resume(): Promise<void> { return Promise.resolve(); }
		createMediaStreamSource() { return { disconnect() {} }; }
		close(): Promise<void> { closed += 1; return Promise.resolve(); }
	}
	replaceBrowserGlobal(context, 'AudioContext', BrowserAudioContext);
	replaceBrowserGlobal(context, 'navigator', { mediaDevices: {
		getUserMedia: () => ++inputs === 1 ? firstInput.promise : Promise.resolve(retryInput),
	} });

	const audio = new TracktionWebAudio();
	const starting = assert.rejects(audio.microphoneBuffers(48_000), (error) => error === outputFailure);
	firstModule.reject(outputFailure);
	assert.equal(await remainsPending(starting), false);
	await starting;
	assert.equal(closed, 1);
	assert.ok((await audio.microphoneBuffers(48_000)).capture);
	firstInput.resolve({ getTracks: () => [lateTrack] });
	assert.equal(await remainsPending(lateStopped.promise), false);
	assert.equal(retryStops, 0);
	await audio.close();
	assert.equal(retryStops, 1);
	assert.equal(closed, 2);
});
