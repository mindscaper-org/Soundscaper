/* SPDX-License-Identifier: AGPL-3.0-only */

import { spawnSync } from 'node:child_process';
import { statfsSync, writeSync } from 'node:fs';
import { freemem, loadavg } from 'node:os';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

export const MACOS_NATIVE_RESOURCE_INTERVAL_MS = 5_000;
const MIB = 1024 ** 2;

export function startMacosNativeResourceMonitor(workRoot, intervalMs = MACOS_NATIVE_RESOURCE_INTERVAL_MS) {
	const worker = new Worker(new URL(import.meta.url), { execArgv: [], workerData: { workRoot, intervalMs } });
	worker.on('error', (error) => {
		writeSync(2, `[macOS native resources] monitor failed: ${error.message}\n`);
	});
	return worker;
}

function reportResources(workRoot) {
	const { bavail, bsize } = statfsSync(workRoot);
	const treeRss = readTreeRssMiB();
	const readings = [
		`available disk ${Math.floor(bavail * bsize / MIB)} MiB`,
		`free system RAM ${Math.floor(freemem() / MIB)} MiB`,
		`Node RSS ${Math.floor(process.memoryUsage.rss() / MIB)} MiB`,
		`process tree RSS ${treeRss === null ? 'unavailable' : `${treeRss} MiB`}`,
		`1-minute load ${loadavg()[0].toFixed(2)}`,
	];
	if (process.platform === 'darwin') {
		const pressure = commandOutput('/usr/bin/memory_pressure', ['-Q'])
			?.match(/System-wide memory free percentage:\s*(\d+%)/u)?.[1];
		const swap = commandOutput('/usr/sbin/sysctl', ['-n', 'vm.swapusage'])?.match(/\bused\s*=\s*(\S+)/u)?.[1];
		readings.push(`memory pressure free ${pressure ?? 'unavailable'}`, `swap used ${swap ?? 'unavailable'}`);
	}
	writeSync(2, `[macOS native resources] ${readings.join(', ')}\n`);
}

function readTreeRssMiB() {
	const output = commandOutput('/bin/ps', ['-axo', 'pid=,ppid=,rss=']);
	if (output === null) return null;
	const children = new Map();
	for (const line of output.trim().split('\n')) {
		const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/u.exec(line);
		if (match === null) continue;
		const [, pid, parent, rss] = match.map(Number);
		const entries = children.get(parent) ?? [];
		entries.push({ pid, rss });
		children.set(parent, entries);
	}
	// The request may straddle a child exit. Keep the process tree rooted at this Node PID.
	const pending = [process.pid];
	let rss = process.memoryUsage.rss() / 1024;
	while (pending.length > 0) {
		for (const child of children.get(pending.pop()) ?? []) {
			rss += child.rss;
			pending.push(child.pid);
		}
	}
	return Math.floor(rss / 1024);
}

function commandOutput(command, args) {
	const result = spawnSync(command, args, { encoding: 'utf8', timeout: 750, maxBuffer: MIB });
	return result.status === 0 ? result.stdout : null;
}

if (!isMainThread) {
	// Writing directly to stderr keeps samples visible even while the parent is in spawnSync.
	reportResources(workerData.workRoot);
	parentPort.postMessage('sampling');
	setInterval(reportResources, workerData.intervalMs, workerData.workRoot);
}
