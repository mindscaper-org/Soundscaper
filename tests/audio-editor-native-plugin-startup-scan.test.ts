/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
	createNativePluginScanController,
	type NativePluginScanAvailability,
	type NativePluginScanResult,
} from '../src/common/editor/controller/effects/native-plugin-scan-controller.ts';
import { scheduleTracktionStartupScan } from '../src/common/editor/ui/soundscaper-plugin-scan-runtime.ts';

function deferred<Value>() {
	let resolve: (value: Value) => void = () => undefined;
	const promise = new Promise<Value>((complete) => { resolve = complete; });
	return { promise, resolve };
}

function fixture() {
	const calls: string[] = [];
	let availabilityQueries = 0;
	const jobs = [deferred<NativePluginScanResult>(), deferred<NativePluginScanResult>()];
	let availability: NativePluginScanAvailability = {
		enabled: true, quarantined: false, payload: { status: 'available' },
		consent: { formats: [{ format: 'vst3', supported: true, granted: true, roots: [
			{ rootId: 'system', name: 'System VST3 folder', admitted: true },
			{ rootId: 'custom', name: 'Custom folder', admitted: true },
			{ rootId: 'excluded', name: 'Excluded folder', admitted: false },
		] }] },
	};
	let tick: (() => void) | null = null;
	const controller = createNativePluginScanController({
		nativePluginAvailability: () => {
			availabilityQueries++;
			return Promise.resolve(availability);
		},
		nativePluginScanProgress: () => Promise.resolve(availability),
		scanNativePlugins: ({ rootId }) => {
			calls.push(rootId);
			return jobs[calls.length - 1]!.promise;
		},
	}, {
		setInterval: (callback) => { tick = callback; return 1; },
		clearInterval: () => { tick = null; },
	});
	return { controller, calls, jobs,
		availabilityQueries: () => availabilityQueries,
		setAvailability: (next: NativePluginScanAvailability) => { availability = next; },
		availability: () => availability,
		tick: async () => { tick?.(); await flush(); },
		hasTimer: () => tick !== null,
	};
}

const result: NativePluginScanResult = { status: 'described', scan: { entries: [{}] } };
async function flush() { for (let index = 0; index < 12; index += 1) await Promise.resolve(); }

test('Tracktion automatic scanning gives foreground input and project work priority', () => {
	const timers = new Map<number, () => void>();
	const idle = new Map<number, () => void>();
	const inputs = new EventTarget();
	let nextId = 0;
	let work = true;
	let scans = 0;
	const schedule = (queue: Map<number, () => void>, callback: () => void) => {
		const id = ++nextId;
		queue.set(id, callback);
		return id;
	};
	const fire = (queue: Map<number, () => void>) => {
		const pending = [...queue.values()];
		queue.clear();
		for (const callback of pending) callback();
	};
	const stop = scheduleTracktionStartupScan(() => { scans++; }, () => work, {
		setTimeout: callback => schedule(timers, callback),
		clearTimeout: id => { timers.delete(id); },
		requestIdleCallback: callback => schedule(idle, callback),
		cancelIdleCallback: id => { idle.delete(id); },
		addEventListener: (name, callback) => inputs.addEventListener(name, callback),
		removeEventListener: (name, callback) => inputs.removeEventListener(name, callback),
	});
	fire(timers);
	inputs.dispatchEvent(new Event('pointerdown'));
	fire(idle);
	assert.equal(scans, 0);
	fire(timers);
	fire(idle);
	assert.equal(scans, 0);
	work = false;
	fire(timers);
	fire(idle);
	assert.equal(scans, 1);
	inputs.dispatchEvent(new Event('keydown'));
	assert.equal(timers.size, 0);
	stop();
});

test('opening starts one background scan and reports folder and helper progress', async () => {
	const f = fixture();
	const operation = f.controller.startOnOpen();
	assert.equal(f.controller.startOnOpen(), operation, 'Strict Mode and repeated mounts share the startup scan');
	await flush();
	assert.deepEqual(f.calls, ['system']);
	assert.equal(f.controller.getSnapshot().currentFolder, 'System VST3 folder');
	assert.equal(f.controller.getSnapshot().total, 2);
	f.setAvailability({ ...f.availability(), scanProgress: { format: 'vst3', progress: 0.5 } });
	await f.tick();
	assert.equal(f.controller.getSnapshot().progress, 0.25);
	f.jobs[0]!.resolve(result);
	await flush();
	assert.deepEqual(f.calls, ['system', 'custom']);
	assert.equal(f.controller.getSnapshot().completed, 1);
	f.jobs[1]!.resolve(result);
	await operation;
	assert.equal(f.controller.getSnapshot().status, 'complete');
	assert.equal(f.controller.getSnapshot().found, 2);
	assert.equal(f.controller.getSnapshot().progress, 1);
	assert.equal(f.availabilityQueries(), 1, 'folder scans reuse the admitted plan and poll lightweight status');
	assert.equal(f.hasTimer(), false);
	await f.controller.startOnOpen();
	assert.deepEqual(f.calls, ['system', 'custom']);
});

test('disabled, unavailable, quarantined, ungranted, and empty installations do not scan', async () => {
	for (const patch of [
		{ enabled: false }, { quarantined: true }, { payload: { status: 'unavailable' } },
		{ consent: { formats: [] } },
		{ consent: { formats: [{ ...fixture().availability().consent.formats[0]!, granted: false }] } },
	]) {
		const f = fixture();
		f.setAvailability({ ...f.availability(), ...patch });
		await f.controller.startOnOpen();
		assert.deepEqual(f.calls, []);
		assert.equal(f.controller.getSnapshot().status, 'idle');
	}
});

test('disabling while a scan runs stops the remaining folders even if a result races cancellation', async () => {
	const f = fixture();
	const operation = f.controller.startOnOpen();
	await flush();
	f.controller.setEnabled(false);
	f.jobs[0]!.resolve(result);
	await operation;
	assert.deepEqual(f.calls, ['system']);
	assert.equal(f.controller.getSnapshot().status, 'cancelled');
	assert.equal(f.controller.getSnapshot().found, 0);
	assert.equal(f.hasTimer(), false);
});

test('a disable observed through the desktop bridge cancels the batch without quarantining or regranting', async () => {
	const f = fixture();
	const operation = f.controller.startOnOpen();
	await flush();
	f.setAvailability({ ...f.availability(), enabled: false });
	await f.tick();
	f.jobs[0]!.resolve({ status: 'failed', code: 'helper-cancelled', message: 'Cancelled' });
	await operation;
	assert.deepEqual(f.calls, ['system']);
	assert.equal(f.controller.getSnapshot().status, 'cancelled');
});

test('manual rescans share the background progress and refuse duplicates', async () => {
	const f = fixture();
	const operation = f.controller.scan();
	assert.equal(f.controller.scan(), operation);
	await flush();
	f.jobs[0]!.resolve({ status: 'failed', code: 'helper-failed', message: 'Scanner failed' });
	await flush();
	f.jobs[1]!.resolve(result);
	await operation;
	assert.equal(f.controller.getSnapshot().status, 'failed');
	assert.equal(f.controller.getSnapshot().found, 1);
	assert.equal(f.controller.getSnapshot().detail, 'System VST3 folder: Scanner failed');
});

test('disposal during availability lookup prevents any scan and is idempotent', async () => {
	const pending = deferred<NativePluginScanAvailability>();
	let scanned = false;
	const controller = createNativePluginScanController({
		nativePluginAvailability: () => pending.promise,
		scanNativePlugins: () => { scanned = true; return Promise.resolve(result); },
	});
	const operation = controller.startOnOpen();
	controller.dispose();
	controller.dispose();
	pending.resolve(fixture().availability());
	await operation;
	assert.equal(scanned, false);
});

test('availability failure is reported and releases timers', async () => {
	const controller = createNativePluginScanController({
		nativePluginAvailability: () => Promise.reject(new Error('Bridge failed')),
		scanNativePlugins: () => Promise.resolve(result),
	});
	await controller.startOnOpen();
	assert.equal(controller.getSnapshot().status, 'failed');
	assert.equal(controller.getSnapshot().detail, 'Bridge failed');
});

test('an unreadable or truncated described result remains visible as a warning', async () => {
	const f = fixture();
	const operation = f.controller.scan();
	await flush();
	f.jobs[0]!.resolve({ status: 'described', scan: { status: 'root-oversized', detail: 'Only a prefix fit.', entries: [{}] } });
	await flush();
	f.jobs[1]!.resolve(result);
	await operation;
	assert.equal(f.controller.getSnapshot().status, 'failed');
	assert.equal(f.controller.getSnapshot().found, 2);
	assert.equal(f.controller.getSnapshot().detail, 'System VST3 folder: Only a prefix fit.');
});

test('a missing standard folder does not erase an earlier scan failure', async () => {
	const f = fixture();
	const operation = f.controller.scan();
	await flush();
	f.jobs[0]!.resolve({ status: 'failed', code: 'helper-failed', message: 'Scanner failed' });
	await flush();
	f.jobs[1]!.resolve({ status: 'failed', code: 'unknown-root', message: 'Missing folder' });
	await operation;
	assert.equal(f.controller.getSnapshot().status, 'failed');
	assert.equal(f.controller.getSnapshot().detail, 'System VST3 folder: Scanner failed');
});

test('a completed folder with incompatible candidates retains its warning while later folders succeed', async () => {
	const f = fixture();
	const operation = f.controller.scan();
	await flush();
	f.jobs[0]!.resolve({ status: 'described', scan: { status: 'scanned',
		detail: 'Some plugins are incompatible. Review them in Plugin Manager.', entries: [{}, {}] } });
	await flush();
	f.jobs[1]!.resolve(result);
	await operation;
	assert.equal(f.controller.getSnapshot().status, 'failed');
	assert.equal(f.controller.getSnapshot().found, 3);
	assert.equal(f.controller.getSnapshot().detail,
		'System VST3 folder: Some plugins are incompatible. Review them in Plugin Manager.');
});
