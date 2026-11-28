/* SPDX-License-Identifier: AGPL-3.0-only */

import { clampFrame } from '../common/editor/engine/buffer-math.ts';
import type { EngineRuntimeOptions } from '../common/editor/engine/lifecycle.ts';
import type { EnginePublicApi } from '../common/editor/engine/public-api.ts';
import { createAudioEditorEngine } from '../common/editor/engine/runtime-class.ts';
import type { EngineProject } from '../common/editor/engine/types.ts';
import type { TracktionProjectBridge } from './tracktion-project-contract.ts';
import { startTracktionPlayback } from './tracktion-transport.ts';

export interface TracktionEditorPlayback extends TracktionProjectBridge {
	open(project: EngineProject, signal: AbortSignal): Promise<string>;
	dispose(): Promise<void>;
}

/** The editor's Play command, position and transport state share the Tracktion clock. */
export function createTracktionEditorEngine(options: EngineRuntimeOptions, playback: TracktionEditorPlayback): EnginePublicApi {
	let playing = false;
	const engine = createAudioEditorEngine({ ...options,
		onPosition: (frame, duration) => { if (!playing) options.onPosition?.(frame, duration); },
		onState: (state) => { if (!playing) options.onState?.(state); },
	});
	const existing = {
		load: engine.loadProject.bind(engine), apply: engine.applyProject.bind(engine), dispose: engine.dispose.bind(engine),
		position: engine.getPositionFrames.bind(engine), state: engine.getState.bind(engine),
		seek: engine.seek.bind(engine), pause: engine.pause.bind(engine), stop: engine.stop.bind(engine),
		loop: engine.setLoop.bind(engine), range: engine.setPlayRange.bind(engine),
	};
	let project: EngineProject | null = null;
	let active: Readonly<{ project: EngineProject; sessionId: string }> | null = null;
	let start: AbortController | null = null;
	let nextStart = Promise.resolve();
	let position = 0;
	let probing = false;
	let timer: ReturnType<typeof setInterval> | undefined;
	let range: Parameters<EnginePublicApi['setPlayRange']>[0] = null;
	let selectionRun: Readonly<{ from: number; start: number; end: number }> | null = null;

	function report(frame: number): void {
		position = frame;
		options.onPosition?.(frame, existing.state().durationFrames);
	}

	function end(state: 'paused' | 'stopped'): void {
		clearInterval(timer);
		timer = undefined;
		if (!playing) return;
		playing = false;
		selectionRun = null;
		existing.seek(position);
		options.onState?.(state);
	}

	function halt(state: 'paused' | 'stopped'): void {
		start?.abort();
		start = null;
		const sessionId = active?.sessionId;
		if (playing && sessionId) {
			void playback.request({ kind: 'stop', sessionId }).catch(console.error);
			end(state);
		} else if (state === 'stopped') existing.stop();
		else existing.pause();
	}

	function replaceProject(next: EngineProject | null): void {
		if (project === next) return;
		halt('stopped');
		project = next;
	}

	const unsubscribe = playback.onPlaybackEnded?.((sessionId, observation) => {
		if (!playing || active?.sessionId !== sessionId) return;
		report(observation.frame);
		end('stopped');
	});
	const unsubscribeLoss = playback.onProjectLost?.((sessionId) => {
		if (active?.sessionId !== sessionId) return;
		active = null;
		end('stopped');
	});

	function observe(sessionId: string): void {
		if (!playing || probing) return;
		probing = true;
		void playback.request({ kind: 'transportStatus', sessionId }).then((observation) => {
			if (playing && active?.sessionId === sessionId) {
				report(observation.frame);
				if (!observation.playing) end('stopped');
			}
		}).catch((error: unknown) => {
			if (active?.sessionId === sessionId) { active = null; end('stopped'); }
			console.error(error);
		}).finally(() => { probing = false; });
	}

	const methods: Partial<EnginePublicApi> = {
		loadProject(next, buffers, settings) {
			replaceProject(next);
			return existing.load(next, buffers, settings);
		},
		async applyProject(next, buffers, settings) {
			await existing.apply(next, buffers, settings);
			if (!settings?.signal?.aborted && settings?.isCurrent?.() !== false) replaceProject(next);
		},
		async play() {
			if (!project) return;
			if (range && !range.overrideLoop) throw new Error('Tracktion frequency selection playback is unavailable.');
			const selection = range;
			const current = project;
			const abort = new AbortController();
			start?.abort();
			start = abort;
			const operation = nextStart.then(async () => {
				if (abort.signal.aborted) return;
				if (active?.project !== current) active = { project: current, sessionId: await playback.open(current, abort.signal) };
				if (abort.signal.aborted) return;
				const { sessionId } = active;
				const { loop, durationFrames } = existing.state();
				const from = existing.position();
				if (loop.endFrame > loop.startFrame) await playback.request({ kind: 'setLoop', sessionId,
					enabled: loop.enabled, start: loop.startFrame, end: loop.endFrame });
				const select = selection && {
					start: from >= selection.startFrame && from < selection.endFrame ? from : selection.startFrame,
					end: selection.endFrame,
				};
				if (!select) await playback.request({ kind: 'seek', sessionId, frame: from < durationFrames ? from : 0 });
				if (abort.signal.aborted) return;
				const started = await startTracktionPlayback(playback, sessionId, select ?? undefined);
				if (abort.signal.aborted) { await playback.request({ kind: 'stop', sessionId }); return; }
				selectionRun = select && selection && { from: select.start, start: selection.startFrame, end: select.end };
				playing = true;
				report(started.frame);
				options.onState?.('playing');
				timer = setInterval(() => observe(sessionId), 50);
			});
			nextStart = operation.catch(() => undefined);
			try { await operation; }
			catch (error) { if (!abort.signal.aborted) throw error; }
			finally { if (start === abort) start = null; }
		},
		getPositionFrames: () => playing ? position : existing.position(),
		getState: () => playing ? { ...existing.state(), state: 'playing', positionFrame: position,
			...(selectionRun && { playbackStartFrame: selectionRun.from, playbackEndFrame: selectionRun.end }) } : existing.state(),
		// A Web Audio node cannot adopt a change on behalf of a Tracktion Edit.
		configureMixerParameter: () => false,
		pause: () => halt('paused'),
		stop: () => halt('stopped'),
		seek(frame) {
			const next = existing.seek(selectionRun ? clampFrame(frame, selectionRun.start, selectionRun.end) : frame);
			if (playing && active) {
				report(next);
				void playback.request({ kind: 'seek', sessionId: active.sessionId, frame: next }).catch(console.error);
			}
			return next;
		},
		setLoop(...loop) {
			const normalized = existing.loop(...loop);
			if (playing && active && normalized.endFrame > normalized.startFrame) {
				void playback.request({ kind: 'setLoop', sessionId: active.sessionId,
					enabled: normalized.enabled, start: normalized.startFrame, end: normalized.endFrame }).catch(console.error);
			}
			return normalized;
		},
		setPlayRange(next) { return range = existing.range(next); },
		async dispose() {
			halt('stopped');
			unsubscribe?.();
			unsubscribeLoss?.();
			try { await playback.dispose(); } finally { await existing.dispose(); }
		},
	};
	return Object.assign(engine, methods);
}
