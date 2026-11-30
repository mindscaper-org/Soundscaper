/* SPDX-License-Identifier: AGPL-3.0-only */

import type { ProcessMetric } from 'electron';
import type { CpuProfilerBridge } from '../src/common/editor/cpu-profile-contract.ts';
import { readClosedDomainArray, readClosedDomainRecord } from '../src/common/foundation/closed-domain-value.ts';

export type TracktionEffectTiming = Readonly<{ key: string; elapsedPercent: number }>;
export type TracktionEffectTimingPage = Readonly<{ effects: readonly TracktionEffectTiming[]; nextOffset: number | null }>;
const pageSize = 24;
const profileScopes = new Set(['track', 'master', 'group', 'send']);

export function readTracktionEffectTimings(value: unknown, offset: number): TracktionEffectTimingPage {
	const { effects, nextOffset } = readClosedDomainRecord(value, 'Tracktion effect timings', ['effects', 'nextOffset']);
	const timings = readClosedDomainArray(effects, 'Tracktion effect timing page', 0, pageSize).map(value => {
		const { key, elapsedPercent } = readClosedDomainRecord(value, 'Tracktion effect timing', ['key', 'elapsedPercent']);
		if (typeof key !== 'string' || key.length > 384 || !isEffectKey(key)
			|| typeof elapsedPercent !== 'number' || !Number.isFinite(elapsedPercent) || elapsedPercent < 0 || elapsedPercent > 100) {
			throw new TypeError('Invalid Tracktion effect timing.');
		}
		return { key, elapsedPercent };
	});
	if (nextOffset !== null && (nextOffset !== offset + pageSize || timings.length !== pageSize)) {
		throw new TypeError('Invalid Tracktion effect timing cursor.');
	}
	return { effects: timings, nextOffset: nextOffset as number | null };
}

function isEffectKey(key: string): boolean {
	try {
		const value: unknown = JSON.parse(key);
		return Array.isArray(value) && value.length === 3 && value.every(item => typeof item === 'string' && item.length > 0)
			&& profileScopes.has(value[0]);
	} catch { return false; }
}

export function createTracktionCpuProfiler(ports: Readonly<{
	now(): number;
	editorCpuSeconds(): number | null;
	readEffects(): Promise<readonly TracktionEffectTiming[]>;
}>): CpuProfilerBridge {
	let previous: { at: number; seconds: number | null } | undefined;
	let generation = 0;
	return Object.freeze({
		async capture() {
			const request = ++generation;
			const at = ports.now(), seconds = ports.editorCpuSeconds();
			const effects = await ports.readEffects();
			if (request !== generation) throw new Error('CPU capture was canceled.');
			const before = previous;
			previous = { at, seconds };
			const durationMs = before ? at - before.at : 0;
			const editorCpuPercent = durationMs > 0 && seconds !== null && before?.seconds != null && seconds >= before.seconds
				? (seconds - before.seconds) * 100_000 / durationMs : null;
			return { durationMs, editorCpuPercent,
				effects: effects.map(timing => ({ ...timing, calls: null, cpuPercent: null })) };
		},
		async cancel() { ++generation; previous = undefined; },
	});
}

export function tracktionEditorCpuSeconds(metrics: readonly ProcessMetric[], ...pids: readonly number[]): number | null {
	let seconds = 0;
	for (const pid of pids) {
		const reading = metrics.find(metric => metric.pid === pid)?.cpu.cumulativeCPUUsage;
		if (typeof reading !== 'number' || !Number.isFinite(reading) || reading < 0) return null;
		seconds += reading;
	}
	return seconds;
}
