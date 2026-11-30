/* SPDX-License-Identifier: AGPL-3.0-only */

import { ensureEbuR128Worklet } from '../ebu-r128-node.js';
import { ensureProjectWorklets } from './effect-worklets.ts';
import { projectEffectRacks } from './project-effects.ts';
import { enableWarmPlaybackMixer, prepareWarmPlaybackMixer } from './warm-playback-mixer.ts';
import type { EngineRuntimeHost } from './runtime-types.ts';
import type { EngineProject } from './types.ts';

const playbackOwners = new WeakSet<object>();

export function enablePlaybackWorkletPreload(engine: object): void {
	playbackOwners.add(engine);
	enableWarmPlaybackMixer(engine);
}

/** Prime context-local modules for the interactive engine without starting transport. */
export function preloadPlaybackWorklets(engine: EngineRuntimeHost, project: EngineProject): void {
	if (!playbackOwners.has(engine)) return;
	if (!engine.durationFrames && ![...projectEffectRacks(project)].some(rack =>
		rack.effects.some(effect => effect.enabled !== false && effect.bypassed !== true))) return;
	const isCurrent = () => !engine.disposed && engine.project === project;
	void Promise.resolve().then(async () => {
		if (!isCurrent()) return;
		const context = await engine.getAudioContext({ resume: false });
		if (!isCurrent() || engine.context !== context) return;
		if (typeof context.audioWorklet?.addModule === 'function' && typeof globalThis.AudioWorkletNode === 'function') {
			await Promise.all([
				ensureProjectWorklets(context, project, { modulesOnly: true }),
				engine.meterListeners.size && (Number(project.masterChannels) || 2) <= 8
					? ensureEbuR128Worklet(context) : undefined,
			]);
		}
		if (isCurrent() && engine.context === context && !engine.graph && !engine.pendingPlayRequest
			&& (engine.state === 'stopped' || engine.state === 'paused')) {
			prepareWarmPlaybackMixer(engine);
		}
	}).catch(() => {
		// Play joins an in-flight load or retries a failed one and owns error reporting.
	});
}
