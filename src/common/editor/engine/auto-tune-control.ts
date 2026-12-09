/* SPDX-License-Identifier: AGPL-3.0-only */

import { autoTuneControlNotes } from '../first-party-effects/auto-tune/project-control.ts';
import type { AutoTuneControlNote } from '../first-party-effects/auto-tune/control-notes.ts';
import type { EngineProject } from './types.ts';
import type { ScheduledParameterRegistry } from './scheduled-parameter-registry.ts';

interface ControlTarget {
	readonly port: Pick<MessagePort, 'postMessage'>;
	readonly trackId: string;
	readonly latencyFrames: number;
}
const targets = new WeakMap<ScheduledParameterRegistry, ControlTarget[]>();

/** Each graph owns its MIDI schedules; sibling graphs in one context never
 * receive each other's seek, render or loop windows. */
export function registerAutoTuneControl(registry: ScheduledParameterRegistry | undefined,
	port: Pick<MessagePort, 'postMessage'>, trackId: string, latencyFrames: number): void {
	if (!registry || !trackId) return;
	const entries = targets.get(registry) ?? [];
	entries.push({ port, trackId, latencyFrames });
	targets.set(registry, entries);
}

interface ControlWindow {
	readonly fromFrame: number;
	readonly toFrame: number;
	readonly contextStartTime: number;
	readonly sampleRate: number;
	readonly contextSampleRate: number;
	readonly transportRate: number;
}
const offlinePlans = new WeakMap<object, readonly ReturnType<typeof prepareControlWindow>[]>();

/** Offline processors must have their controls before the first render quantum. */
export function setOfflineAutoTuneControlWindows(context: Readonly<{ sampleRate: number }>, project: EngineProject,
	ranges: readonly Readonly<{ startFrame: number; endFrame: number }>[], sampleRate: number): () => void {
	let contextStartTime = 0;
	const windows = ranges.map(range => {
		const window = { fromFrame: range.startFrame, toFrame: range.endFrame, contextStartTime,
			sampleRate, contextSampleRate: context.sampleRate, transportRate: 1 };
		contextStartTime += (range.endFrame - range.startFrame) / sampleRate;
		return prepareControlWindow(project, window);
	});
	offlinePlans.set(context, windows);
	return () => { if (offlinePlans.get(context) === windows) offlinePlans.delete(context); };
}

export function initialAutoTuneControlSchedules(context: object, trackId: string, latencyFrames: number) {
	const windows = offlinePlans.get(context);
	return windows && trackId ? windows.map(schedule => schedule(trackId, latencyFrames)) : [];
}

export function scheduleAutoTuneControls(project: EngineProject, registry: ScheduledParameterRegistry | null,
	options: ControlWindow): void {
	const registered = registry && targets.get(registry);
	if (!registered?.length) return;
	const schedule = prepareControlWindow(project, options);
	for (const target of registered) target.port.postMessage(schedule(target.trackId, target.latencyFrames));
}

/** Share one guide's clip projection across all worklets in this transport window. */
function prepareControlWindow(project: EngineProject, options: ControlWindow) {
	const frames = Math.max(1, Math.round((options.toFrame - options.fromFrame) * options.contextSampleRate / options.sampleRate / options.transportRate));
	const contextStart = Math.round(options.contextStartTime * options.contextSampleRate);
	const guides = new Map<string, readonly AutoTuneControlNote[]>();
	return (trackId: string, latencyFrames: number) => {
		let notes = guides.get(trackId);
		if (!notes) {
			notes = autoTuneControlNotes(project, trackId, options.fromFrame, frames, options.contextSampleRate / options.transportRate);
			guides.set(trackId, notes);
		}
		const origin = contextStart + latencyFrames;
		return { type: 'control-notes' as const, notes: notes.map(note => ({
			...note, startFrame: note.startFrame + origin, endFrame: note.endFrame + origin,
		})), fromFrame: origin, toFrame: origin + frames };
	};
}
