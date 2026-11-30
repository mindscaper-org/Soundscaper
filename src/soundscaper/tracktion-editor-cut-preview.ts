/* SPDX-License-Identifier: AGPL-3.0-only */

import { clampFrame } from '../common/editor/engine/buffer-math.ts';
import type { EngineCutPreviewRenderer } from '../common/editor/engine/cut-preview.ts';
import type { EngineAudioContext, EngineCutPreviewSegment, EngineCutPreviewSelection, EngineStateSnapshot } from '../common/editor/engine/public-api.ts';
import type { EngineProject } from '../common/editor/engine/types.ts';
import type { TracktionEditorPlayback } from './tracktion-editor-playback.ts';
import { confirmTracktionStartFrame } from './tracktion-transport.ts';

type State = 'playing' | 'paused' | 'stopped';
type Clock = Readonly<{ context: EngineAudioContext; audibleStart: number; latencyFrames: number }>;
type Plan = Readonly<{ sampleRate: number; beforeStart: number; beforeFrames: number; afterStart: number; totalFrames: number }>;
type Preview = Readonly<{ plan: Plan; sessionId: string; offset: number; clock?: Clock }>;

interface Ports {
	readonly playback: TracktionEditorPlayback;
	readonly render?: EngineCutPreviewRenderer | null;
	getProject(): EngineProject | null;
	getDuration(): number;
	getContext(): Promise<EngineAudioContext>;
	getGain(): number;
	serialize<T>(operation: () => Promise<T>): Promise<T>;
	report(frame: number): void;
	transition(state: State, frame: number): void;
}

function timeline(plan: Plan, offset: number): number {
	return offset < plan.beforeFrames ? plan.beforeStart + offset : plan.afterStart + offset - plan.beforeFrames;
}

function elapsed(preview: Preview): number {
	const { offset, clock, plan } = preview;
	return clock ? clampFrame(offset + Math.floor(Math.max(0, clock.context.currentTime - clock.audibleStart) * plan.sampleRate), 0, plan.totalFrames) : offset;
}

/** Join the rendered segments on Tracktion's transport and publish their original timeline positions. */
export function createTracktionEditorCutPreview(ports: Ports) {
	let preview: Preview | null = null;
	let pending: AbortController | null = null;
	let timer: ReturnType<typeof setInterval> | undefined;
	let probing: Preview | null = null;
	let lastSession: string | null = null;

	function command(sessionId: string, kind: 'close' | 'stop') {
		void ports.serialize(async () => {
			if (lastSession !== sessionId) return;
			if (kind === 'close') lastSession = null;
			await ports.playback.request({ kind, sessionId });
		}).catch(console.error);
	}

	function finish(current: Preview, offset: number, lost = false): void {
		clearInterval(timer);
		preview = null;
		if (lost) lastSession = null;
		else command(current.sessionId, 'close');
		ports.transition('stopped', timeline(current.plan, offset));
	}

	function tick(current: Preview): void {
		if (preview !== current) return;
		const offset = elapsed(current);
		ports.report(timeline(current.plan, offset));
		if (offset < current.plan.totalFrames || probing === current) return;
		probing = current;
		void ports.playback.request({ kind: 'transportStatus', sessionId: current.sessionId }).then(status => {
			if (preview === current && !status.playing) finish(current, current.plan.totalFrames);
		}).catch((error: unknown) => {
			if (preview === current) { finish(current, offset, true); console.error(error); }
		}).finally(() => { if (probing === current) probing = null; });
	}

	async function start(current: Preview, signal: AbortSignal): Promise<void> {
		const startClock = ports.playback.startOnCaptureClock;
		if (!startClock) throw new Error('The Tracktion preview output clock is unavailable.');
		const context = await ports.getContext();
		signal.throwIfAborted();
		const { sessionId } = current;
		await ports.playback.request({ kind: 'setPlaybackMonitoring', sessionId, rate: 1, enabled: false, gain: ports.getGain() });
		await ports.playback.request({ kind: 'seek', sessionId, frame: current.offset });
		signal.throwIfAborted();
		let clock: Clock | undefined;
		await startClock(sessionId, context, async latencyFrames => {
			const startFrame = await confirmTracktionStartFrame(context, 0);
			signal.throwIfAborted();
			clock = { context, audibleStart: (startFrame + latencyFrames) / context.sampleRate, latencyFrames };
			return startFrame;
		}, signal);
		signal.throwIfAborted();
		if (!clock) throw new Error('Tracktion did not start the cut preview.');
		const playing = preview = { ...current, clock };
		ports.transition('playing', timeline(playing.plan, playing.offset));
		timer = setInterval(() => tick(playing), 40);
	}

	async function withStart(prepare: (signal: AbortSignal) => Promise<Preview>, ownsSession = false): Promise<void> {
		pending?.abort();
		const request = pending = new AbortController();
		const { signal } = request;
		let current: Preview | undefined;
		try {
			const prepared = current = await prepare(signal);
			await ports.serialize(() => { signal.throwIfAborted(); return start(prepared, signal); });
		} catch (error) {
			if (ownsSession && current) command(current.sessionId, 'close');
			if (!signal.aborted) throw error;
		} finally { if (pending === request) pending = null; }
	}

	async function play(selection: EngineCutPreviewSelection, interrupt: () => void): Promise<void> {
		const project = ports.getProject();
		if (!project) throw new Error('Load an audio editor project before playback.');
		if (!Number.isSafeInteger(selection.startFrame) || !Number.isSafeInteger(selection.endFrame)
			|| selection.endFrame <= selection.startFrame) throw new RangeError('Cut preview requires a time selection.');
		const duration = ports.getDuration(), sampleRate = project.sampleRate ?? 48_000;
		const cutStart = clampFrame(selection.startFrame, 0, duration), cutEnd = clampFrame(selection.endFrame, cutStart, duration);
		const beforeStart = Math.max(0, cutStart - sampleRate * 2), afterEnd = Math.min(duration, cutEnd + sampleRate);
		const beforeFrames = cutStart - beforeStart, afterFrames = afterEnd - cutEnd;
		const plan = { sampleRate, beforeStart, beforeFrames, afterStart: afterFrames ? cutEnd : cutStart, totalFrames: beforeFrames + afterFrames };
		if (!plan.totalFrames) throw new RangeError('There is no audio outside the selection to preview.');
		const track = project.tracks?.find(item => (item.type ?? 'audio') === 'audio'
			&& (!selection.trackIds?.length || selection.trackIds.includes(String(item.id))));
		if (!track) throw new Error('Select an audio track to preview the cut.');
		interrupt();
		discard();
		const openPreparedPcm = ports.playback.openPreparedPcm?.bind(ports.playback);
		await withStart(async signal => {
			const rendered = await ports.render?.({ project, trackId: String(track.id), cutStart, cutEnd, beforeStart, afterEnd, signal });
			signal.throwIfAborted();
			if (!rendered || !openPreparedPcm) throw new Error('Tracktion cannot render this cut preview.');
			if (!rendered.channels.length || rendered.channels.some(plane => plane.length !== plan.totalFrames)) {
				throw new RangeError('Cut preview returned an inexact joined extent.');
			}
			const sessionId = await ports.serialize(async () => {
				signal.throwIfAborted();
				return lastSession = await openPreparedPcm(rendered, sampleRate, signal);
			});
			return { plan, sessionId, offset: 0 };
		}, true);
	}

	function halt(state: 'paused' | 'stopped'): boolean {
		const wasPending = pending !== null;
		pending?.abort();
		pending = null;
		const current = preview;
		if (!current) return wasPending;
		if (state === 'stopped') finish(current, 0);
		else if (current.clock) {
			clearInterval(timer);
			const offset = elapsed(current);
			preview = { plan: current.plan, sessionId: current.sessionId, offset };
			command(current.sessionId, 'stop');
			ports.transition('paused', timeline(current.plan, offset));
		}
		return true;
	}

	function discard(): void {
		pending?.abort();
		pending = null;
		if (preview) finish(preview, elapsed(preview));
	}

	return {
		play, halt, discard,
		preparing: () => pending !== null,
		resume(): Promise<void> | null {
			const current = preview;
			return current && !current.clock && current.offset < current.plan.totalFrames ? withStart(async () => current) : null;
		},
		ended(sessionId: string): void { if (preview?.clock && preview.sessionId === sessionId) finish(preview, preview.plan.totalFrames); },
		lost(sessionId: string): void {
			if (lastSession === sessionId) lastSession = null;
			if (preview?.sessionId === sessionId) finish(preview, elapsed(preview), true);
		},
		setGain(gain: number): void {
			const sessionId = preview?.clock && preview.sessionId;
			if (sessionId) void ports.playback.request({ kind: 'setPlaybackMonitoring', sessionId, rate: 1, enabled: false, gain }).catch(console.error);
		},
		position: () => preview ? timeline(preview.plan, elapsed(preview)) : null,
		clock: () => preview?.clock,
		state(snapshot: EngineStateSnapshot): EngineStateSnapshot | null {
			return preview ? { ...snapshot, state: preview.clock ? 'playing' : 'paused', cutPreview: true,
				positionFrame: timeline(preview.plan, elapsed(preview)), playbackRate: 1, playbackMode: 'normal',
				playbackStartFrame: timeline(preview.plan, preview.offset), playbackEndFrame: timeline(preview.plan, preview.plan.totalFrames),
				loop: { ...snapshot.loop, enabled: false } } : null;
		},
		segments(): readonly EngineCutPreviewSegment[] | null {
			if (!preview?.clock) return null;
			const { plan, offset, clock } = preview;
			const beforeLeft = Math.max(0, plan.beforeFrames - offset), afterOffset = Math.max(0, offset - plan.beforeFrames);
			return [
				...(beforeLeft ? [{ startFrame: plan.beforeStart + offset, endFrame: plan.beforeStart + plan.beforeFrames, contextStartTime: clock.audibleStart }] : []),
				...(plan.totalFrames > plan.beforeFrames + afterOffset ? [{ startFrame: plan.afterStart + afterOffset,
					endFrame: timeline(plan, plan.totalFrames), contextStartTime: clock.audibleStart + beforeLeft / plan.sampleRate }] : []),
			];
		},
	};
}
