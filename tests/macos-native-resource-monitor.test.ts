/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { MACOS_NATIVE_RESOURCE_INTERVAL_MS } from '../scripts/lib/macos-native-resource-monitor.mjs';

test('native resource sampling continues while the build thread is blocked', () => {
	assert.equal(MACOS_NATIVE_RESOURCE_INTERVAL_MS, 5_000);
	const monitor = new URL('../scripts/lib/macos-native-resource-monitor.mjs', import.meta.url);
	const program = `
		import { writeSync } from 'node:fs';
		import { startMacosNativeResourceMonitor } from ${JSON.stringify(monitor.href)};
		const worker = startMacosNativeResourceMonitor(${JSON.stringify(tmpdir())}, 50);
		await new Promise((resolve, reject) => {
			worker.once('message', resolve);
			worker.once('error', reject);
		});
		writeSync(2, 'start blocking\\n');
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 750);
		writeSync(2, 'end blocking\\n');
		await worker.terminate();
	`;
	const result = spawnSync(process.execPath, ['--input-type=module', '-e', program], {
		encoding: 'utf8', timeout: 10_000,
	});
	const diagnostics = result.stderr;
	assert.equal(result.status, 0, diagnostics);
	const duringBlock = diagnostics.split('start blocking\n')[1]?.split('end blocking\n')[0] ?? '';
	const samples = duringBlock.match(/\[macOS native resources\]/gu) ?? [];
	assert.ok(samples.length >= 2, diagnostics);
	assert.match(duringBlock, /disk \d+ MiB.*RAM \d+ MiB.*tree RSS \d+ MiB/u);
});
