/* SPDX-License-Identifier: AGPL-3.0-only */

import { clampFrame } from '../common/editor/engine/buffer-math.ts';
import { cancelCutPreviewRender } from '../common/editor/engine/cut-preview.ts';
import type { EngineRuntimeOptions } from '../common/editor/engine/lifecycle.ts';
import type { EnginePublicApi } from '../common/editor/engine/public-api.ts';
import { createAudioEditorEngine } from '../common/editor/engine/runtime-class.ts';
import type { EngineProject } from '../common/editor/engine/types.ts';
import type { TracktionPlaybackBand, TracktionProjectBridge } from './tracktion-project-contract.ts';
import { startTracktionPlayback } from './tracktion-transport.ts';

export interface TracktionEditorPlayback extends TracktionProjectBridge {
	open(project: EngineProject, signal: AbortSignal): Promise<string>;
	dispose(): Promise<void>;
}

/** The editor's Play command, position and transport state share the Tracktion clock. */
export function createTracktionEditorEngine(options: EngineRuntimeOptions, playback: TracktionEditorPlayback): EnginePublicApi {
	let run: Readonly<{ state: 'playing' | 'paused'; origin: number | null }> | null = null;
	let project: EngineProject | null = null;
	const renderCutPreview = options.cutPreviewRenderer;
	const engine = createAudioEditorEngine({ ...options,
		// The detached Edit consumes the document snapshot. The shared engine adds
		// transient clip and source fields for its own playback graph.
		...(renderCutPreview && { cutPreviewRenderer: (request) => renderCutPreview({ ...request, project: project ?? request.project }) }),
		onPosition: (frame, duration) => { if (run?.state !== 'playing') options.onPosition?.(frame, duration); },
		onState: (state) => {
			if (run?.state === 'playing') return;
			if (state === 'playing') run = null;
			options.onState?.(state);
		},
	});
	const existing = {
		load: engine.loadProject.bind(engine), apply: engine.applyProject.bind(engine), dispose: engine.dispose.bind(engine),
		position: engine.getPositionFrames.bind(engine), state: engine.getState.bind(engine),
		play: engine.play.bind(engine),
		seek: engine.seek.bind(engine), pause: engine.pause.bind(engine), stop: engine.stop.bind(engine),
		loop: engine.setLoop.bind(engine), range: engine.setPlayRange.bind(engine), frequency: engine.setPlaybackFrequencyRange.bind(engine),
	};
	let active: Readonly<{ project: EngineProject; sessionId: string }> | null = null;
	let start: AbortController | null = null;
	let nextStart = Promise.resolve();
	let position = 0;
	let probing = false;
	let timer: ReturnType<typeof setInterval> | undefined;
	let range: Parameters<EnginePublicApi['setPlayRange']>[0] = null;
	let frequency: TracktionPlaybackBand | null = null;
	let selectionRun: Readonly<{ from: number; start: number; end: number }> | null = null;

	function report(frame: number): void {
		position = frame;
		options.onPosition?.(frame, existing.state().durationFrames);
	}

	function end(state: 'paused' | 'stopped', frame = position): void {
		clearInterval(timer);
		timer = undefined;
		if (!run) return;
		run = state === 'paused' ? { state, origin: run.origin } : null;
		retireFrequency();
		selectionRun = null;
		range = existing.range(null);
		existing.seek(frame);
		options.onState?.(state);
	}

	function retireFrequency(): void {
		if (frequency) frequency = existing.frequency(null);
	}

	function halt(state: 'paused' | 'stopped'): void {
		start?.abort();
		start = null;
		retireFrequency();
		const sessionId = active?.sessionId;
		if (run?.state === 'playing' && sessionId) {
			void playback.request({ kind: 'stop', sessionId }).catch(console.error);
		}
		if (run?.state === 'playing') end(state, state === 'stopped' ? run.origin ?? position : position);
		else if (run?.state === 'paused' && state === 'stopped') end(state, run.origin ?? existing.position());
		else if (state === 'stopped') { range = null; existing.stop(); }
		else existing.pause();
	}

	function replaceProject(next: EngineProject | null): void {
		if (project === next) return;
		halt('stopped');
		project = next;
	}

	const unsubscribe = playback.onPlaybackEnded?.((sessionId, observation) => {
		if (run?.state !== 'playing' || active?.sessionId !== sessionId) return;
		end('stopped', observation.frame);
	});
	const unsubscribeLoss = playback.onProjectLost?.((sessionId) => {
		if (active?.sessionId !== sessionId) return;
		active = null;
		if (run?.state === 'playing') end('stopped');
	});

	function observe(sessionId: string): void {
		const observedRun = run;
		if (observedRun?.state !== 'playing' || probing) return;
		probing = true;
		void playback.request({ kind: 'transportStatus', sessionId }).then((observation) => {
			if (run === observedRun && active?.sessionId === sessionId) {
				if (observation.playing) report(observation.frame);
				else end('stopped', observation.frame);
			}
		}).catch((error: unknown) => {
			if (run === observedRun && active?.sessionId === sessionId) { active = null; end('stopped'); }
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
		async play(playOptions) {
			if (!project || run?.state === 'playing') return;
			cancelCutPreviewRender(engine);
			if (!range && existing.state().cutPreview) return await existing.play(playOptions);
			const selection = range;
			const band = frequency;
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
				if (!selection && loop.endFrame > loop.startFrame) await playback.request({ kind: 'setLoop', sessionId,
					enabled: loop.enabled, start: loop.startFrame, end: loop.endFrame });
				const select = selection && {
					start: from >= selection.startFrame && from < selection.endFrame ? from : selection.startFrame,
					end: selection.endFrame,
					...(band && { frequency: band }),
				};
				const cursor = from < durationFrames ? from : 0;
				const origin = select?.start ?? (loop.enabled && (cursor < loop.startFrame || cursor >= loop.endFrame)
					? loop.startFrame : cursor);
				if (!select) await playback.request({ kind: 'seek', sessionId, frame: origin });
				if (abort.signal.aborted) return;
				await startTracktionPlayback(playback, sessionId, select ?? undefined);
				if (abort.signal.aborted) { await playback.request({ kind: 'stop', sessionId }); return; }
				selectionRun = select && selection && { from: select.start, start: selection.startFrame, end: select.end };
				run = { state: 'playing', origin: run?.origin ?? origin };
				report(origin);
				options.onState?.('playing');
				timer = setInterval(() => observe(sessionId), 50);
			});
			nextStart = operation.catch(() => undefined);
			try { await operation; }
			catch (error) { if (!abort.signal.aborted) throw error; }
			finally { if (start === abort) start = null; }
		},
		getPositionFrames: () => run?.state === 'playing' ? position : existing.position(),
		getState() {
			const snapshot = existing.state();
			return run ? { ...snapshot, state: run.state,
				...(selectionRun && { playbackStartFrame: selectionRun.from, playbackEndFrame: selectionRun.end }) } : snapshot;
		},
		// A Web Audio node cannot adopt a change on behalf of a Tracktion Edit.
		configureMixerParameter: () => false,
		pause: () => halt('paused'),
		stop: () => halt('stopped'),
		seek(frame) {
			if (run?.state === 'paused') run = { state: 'paused', origin: null };
			const next = existing.seek(selectionRun ? clampFrame(frame, selectionRun.start, selectionRun.end) : frame);
			if (run?.state === 'playing' && active) {
				report(next);
				void playback.request({ kind: 'seek', sessionId: active.sessionId, frame: next }).catch(console.error);
			}
			return next;
		},
		setLoop(...loop) {
			const normalized = existing.loop(...loop);
			if (run?.state === 'playing' && active && normalized.endFrame > normalized.startFrame) {
				void playback.request({ kind: 'setLoop', sessionId: active.sessionId,
					enabled: normalized.enabled, start: normalized.startFrame, end: normalized.endFrame }).catch(console.error);
			}
			return normalized;
		},
		setPlayRange(next) { return range = existing.range(next); },
		setPlaybackFrequencyRange(next) { return frequency = existing.frequency(next); },
		async dispose() {
			halt('stopped');
			unsubscribe?.();
			unsubscribeLoss?.();
			try { await playback.dispose(); } finally { await existing.dispose(); }
		},
	};
	return Object.assign(engine, methods);
}
