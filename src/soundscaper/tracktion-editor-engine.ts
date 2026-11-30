/* SPDX-License-Identifier: AGPL-3.0-only */

import { normalizeAutomationLaneV21 } from '../common/editor/automation-lane-v21.ts';
import { clampFrame, normalizePlayAtSpeedRate } from '../common/editor/engine/buffer-math.ts';
import type { ClockedPlaybackStartHook } from '../common/editor/engine/clocked-playback-start.ts';
import type { EngineRuntimeOptions } from '../common/editor/engine/lifecycle.ts';
import type { EngineAudioContext, EngineMixerParameterPreview, EnginePlayAtSpeedOptions, EnginePublicApi, EngineRackEffectCommit, EngineSourceBufferInput } from '../common/editor/engine/public-api.ts';
import { tracktionMidiAudition } from './tracktion-midi-audition.ts';
import { createAudioEditorEngine } from '../common/editor/engine/runtime-class.ts';
import type { EngineProject } from '../common/editor/engine/types.ts';
import { createTracktionAutomationPreview, hasTracktionEffectAutomationPreview } from './tracktion-automation-preview.ts';
import { tracktionPlaybackFrame } from './tracktion-edit-projection.ts';
import { createTracktionEditorCutPreview } from './tracktion-editor-cut-preview.ts';
import { createTracktionDynamicsAnalysis, createTracktionRackSettingsControl } from './tracktion-editor-rack-settings.ts';
import { createTracktionEditorEqControls } from './tracktion-editor-eq-controls.ts';
import type { TracktionEditorPlayback } from './tracktion-editor-playback.ts';
import { createTracktionEditorScrub } from './tracktion-editor-scrub.ts';
import { isTracktionHostedOutputRate } from './tracktion-hosted-output-contract.ts';
import { createTracktionPlaybackWorkers } from './tracktion-playback-workers.ts';
import type { TracktionPlaybackBand } from './tracktion-project-contract.ts';
import { tracktionTimelineRendering, type TracktionTimelineRenderers } from './tracktion-timeline-rendering.ts';
import { confirmTracktionStartFrame, startTracktionPlayback } from './tracktion-transport.ts';

export type TracktionEditorEngineOptions = EngineRuntimeOptions & TracktionTimelineRenderers;
type PlaybackMode = 'normal' | 'naive';
type ClockedPlayback = Readonly<{ context: EngineAudioContext; time: number; latencyFrames: number }>;
type ClockedStart = Readonly<{ context: EngineAudioContext; time: number; hook: ClockedPlaybackStartHook | undefined }>;
type TracktionRun = Readonly<{
	state: 'playing' | 'paused';
	origin: number | null;
	from: number;
	rate: number;
	mode: PlaybackMode;
	clocked?: ClockedPlayback;
}>;

/** The editor's Play command, position and transport state share the Tracktion clock. */
export function createTracktionEditorEngine(options: TracktionEditorEngineOptions, playback: TracktionEditorPlayback): EnginePublicApi & EngineMixerParameterPreview & EngineRackEffectCommit {
	let run: TracktionRun | null = null;
	let project: EngineProject | null = null;
	let stagedSources: { project: EngineProject; buffers: EngineSourceBufferInput } | undefined;
	const positionListeners = new Set<NonNullable<EngineRuntimeOptions['onPosition']>>();
	const stateListeners = new Set<NonNullable<EngineRuntimeOptions['onState']>>();
	if (options.onPosition) positionListeners.add(options.onPosition);
	if (options.onState) stateListeners.add(options.onState);
	const publishPosition = (frame: number, duration: number) => { for (const listener of positionListeners) listener(frame, duration); };
	const publishState = (state: string) => { for (const listener of stateListeners) listener(state); };
	const scrubber = createTracktionEditorScrub(playback, async (signal) => {
		const sessionId = project && await openSession(project, undefined, signal);
		if (sessionId && !signal.aborted) await configureMonitoring(sessionId, 1, false);
		return sessionId;
	}, serialize);
	const { cutPreviewRenderer, ...runtimeOptions } = options;
	const engine = createAudioEditorEngine({ ...runtimeOptions,
		async preparedSpeedRenderer(request) {
			const rendered = await options.preparedSpeedRenderer?.(request);
			request.signal?.throwIfAborted();
			if (!rendered) throw new Error('Tracktion cannot render this pitch-preserving playback.');
			return rendered;
		},
		scrubAuditioner: scrubber.audition,
		onPosition: (frame, duration) => { if (run?.state !== 'playing') publishPosition(frame, duration); },
		onState: (state) => {
			if (run?.state === 'playing') return;
			if (state === 'playing') run = null;
			publishState(state);
		},
	});
	const existing = {
		load: engine.loadProject.bind(engine), apply: engine.applyProject.bind(engine), dispose: engine.dispose.bind(engine),
		position: engine.getPositionFrames.bind(engine), state: engine.getState.bind(engine),
		speed: engine.playAtSpeed.bind(engine),
		gain: engine.setPlaybackGain.bind(engine), output: engine.setOutputDevice.bind(engine),
		scrub: engine.scrub.bind(engine), endScrub: engine.endScrub.bind(engine),
		seek: engine.seek.bind(engine), pause: engine.pause.bind(engine), stop: engine.stop.bind(engine),
		loop: engine.setLoop.bind(engine), range: engine.setPlayRange.bind(engine), frequency: engine.setPlaybackFrequencyRange.bind(engine),
		latency: engine.getPlaybackGraphLatencyFrames.bind(engine), audibleStart: engine.getPlaybackAudibleStartTime.bind(engine),
	};
	const workers = createTracktionPlaybackWorkers(engine, command => playback.request(command));
	let active: Readonly<{ project: EngineProject; sessionId: string; rate: number; hostedRate: number | undefined }> | null = null;
	const automationPreview = createTracktionAutomationPreview(playback, () => active?.sessionId ?? null, serialize,
		address => hasTracktionEffectAutomationPreview(active?.project, address));
	let monitoring: Readonly<{ sessionId: string; rate: number; enabled: boolean; gain: number; pending: Promise<void> }> | null = null;
	let metronomeEnabled = false;
	let start: AbortController | null = null;
	let nextStart = Promise.resolve();
	let position = 0;
	let probing = false;
	let transportRevision = 0;
	let timer: ReturnType<typeof setInterval> | undefined;
	let range: Parameters<EnginePublicApi['setPlayRange']>[0] = null;
	let frequency: TracktionPlaybackBand | null = null;
	let selectionRun: Readonly<{ from: number; start: number; end: number }> | null = null;
	let pendingGraphLatency: number | undefined;
	const cut = createTracktionEditorCutPreview({ playback, render: cutPreviewRenderer, serialize, report,
		getProject: () => project, getDuration: () => existing.state().durationFrames,
		getContext: () => engine.getAudioContext(), getGain: () => engine.getPlaybackGain(),
		transition(state, frame) { if (state === 'stopped') existing.stop(); existing.seek(frame); publishState(state); } });

	function serialize<Value>(action: () => Promise<Value>): Promise<Value> {
		if (playback.serializeTransport) return playback.serializeTransport(action);
		const result = nextStart.then(action);
		nextStart = result.then(() => undefined, () => undefined);
		return result;
	}

	async function openSession(current: EngineProject, rate: number | undefined, signal: AbortSignal, captureRate?: number): Promise<string | null> {
		const speed = rate ?? 1;
		const hostedRate = playback.separateCaptureClockSession || current.sampleRate !== captureRate ? captureRate : undefined;
		const cached = active;
		if (cached?.rate === speed && cached.hostedRate === hostedRate) {
			if (cached.project === current) return cached.sessionId;
			if (cached.project.id === current.id && cached.project.sampleRate === current.sampleRate
				&& await playback.refreshStoppedProject?.(current, cached.sessionId, signal) && active === cached) {
				active = { ...cached, project: current };
				return cached.sessionId;
			}
		}
		signal.throwIfAborted();
		const sessionId = await playback.open(current, signal, rate);
		if (sessionId) active = { project: current, sessionId, rate: speed, hostedRate };
		return sessionId;
	}

	function configureMonitoring(sessionId: string, rate: number, enabled: boolean): Promise<void> {
		const gain = engine.getPlaybackGain();
		if (monitoring?.sessionId === sessionId && monitoring.rate === rate && monitoring.enabled === enabled && monitoring.gain === gain) {
			return monitoring.pending;
		}
		const pending = playback.request({ kind: 'setPlaybackMonitoring', sessionId, rate, enabled, gain }).then(() => undefined, (error: unknown) => {
			if (monitoring?.pending === pending) monitoring = null;
			throw error;
		});
		monitoring = { sessionId, rate, enabled, gain, pending };
		return pending;
	}

	function report(frame: number): void {
		position = frame;
		publishPosition(frame, existing.state().durationFrames);
	}

	function timelineFrame(frame: number, rate: number): number {
		const { durationFrames } = existing.state();
		return frame === tracktionPlaybackFrame(durationFrames, rate) ? durationFrames : Math.round(frame * rate);
	}

	function assertTracktionLoop(loop: ReturnType<EnginePublicApi['setLoop']>, rate: number): void {
		const sampleRate = project?.sampleRate ?? 48_000;
		if (loop.enabled && ((loop.endFrame - loop.startFrame) / rate < 0.01 * sampleRate
			|| loop.endFrame / rate > 48 * 3600 * sampleRate)) {
			throw new Error('This loop is outside Tracktion’s playback range.');
		}
	}

	function end(state: 'paused' | 'stopped', frame = position): void {
		clearInterval(timer);
		timer = undefined;
		if (!run) return;
		workers.stopped();
		run = state === 'paused' ? { ...run, state } : null;
		automationPreview.clearAll();
		retireFrequency();
		selectionRun = null;
		range = existing.range(null);
		existing.seek(frame);
		publishState(state);
	}

	function retireFrequency(): void {
		if (frequency) frequency = existing.frequency(null);
	}

	function finishScrub(): number {
		scrubber.end();
		return existing.endScrub();
	}

	function halt(state: 'paused' | 'stopped'): void {
		transportRevision += 1;
		if (cut.halt(state)) return;
		scrubber.end();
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
		cut.ended(sessionId);
		if (run?.state !== 'playing' || active?.sessionId !== sessionId) return;
		end('stopped', timelineFrame(observation.frame, run.rate));
	});
	const activePlayingEdit = () => run?.state === 'playing' ? active : null;

	function forgetSession(sessionId: string): void {
		cut.lost(sessionId);
		if (active?.sessionId !== sessionId) return;
		scrubber.end(false);
		monitoring = null;
		active = null;
		automationPreview.clearAll();
		if (run?.state === 'playing') end('stopped');
	}
	const unsubscribeLoss = playback.onProjectLost?.(forgetSession);
	const unsubscribeReplacement = playback.onSessionReplaced?.(forgetSession);

	function observe(sessionId: string): void {
		const observedRun = run;
		if (observedRun?.state !== 'playing' || probing) return;
		const clock = observedRun.clocked;
		if (clock && clock.context.currentTime < clock.time + clock.latencyFrames / clock.context.sampleRate) return;
		probing = true;
		void playback.request({ kind: 'transportStatus', sessionId }).then((observation) => {
			if (run === observedRun && active?.sessionId === sessionId) {
				const frame = timelineFrame(observation.frame, observedRun.rate);
				if (observation.playing) report(frame);
				else end('stopped', frame);
			}
		}).catch((error: unknown) => {
			if (run !== observedRun || active?.sessionId !== sessionId) return;
			active = null;
			end('stopped');
			console.error(error);
		}).finally(() => { probing = false; });
	}

	function refreshLiveEdit(next: EngineProject, buffers: Parameters<EnginePublicApi['applyProject']>[1],
		settings: Parameters<EnginePublicApi['applyProject']>[2]): Promise<boolean> {
		return serialize(async () => {
			const current = active;
			const previous = project;
			if (!current || run?.state !== 'playing' || next.id !== current.project.id
				|| next.sampleRate !== current.project.sampleRate || settings?.signal?.aborted || settings?.isCurrent?.() === false) return false;
			if (!await playback.refreshPlayingProject?.(next, current.sessionId, settings?.signal)) return false;
			// Account for an acknowledged move even if a newer document task superseded it.
			if (active !== current) return false;
			active = { ...current, project: next };
			if (project === previous && !settings?.signal?.aborted && settings?.isCurrent?.() !== false) {
				project = next;
				await existing.apply(next, buffers, settings);
			}
			return true;
		});
	}

	async function beginPlayback(rate: number, mode: PlaybackMode, signal: AbortSignal, clock?: ClockedStart): Promise<ClockedPlayback | undefined> {
		cut.discard();
		const selection = mode === 'normal' ? range : null;
		const band = frequency;
		return await serialize(async () => {
			const current = project;
			if (!current || signal.aborted) return;
			const sessionId = await openSession(current, mode === 'naive' ? rate : undefined, signal, clock?.context.sampleRate);
			if (signal.aborted) return;
			if (!sessionId) throw new Error('Tracktion cannot play this project.');
			await workers.prepare(sessionId, signal);
			const { loop, durationFrames } = existing.state();
			if (!selection) assertTracktionLoop(loop, rate);
			const from = existing.position();
			const startFrame = tracktionPlaybackFrame(loop.startFrame, rate);
			const endFrame = tracktionPlaybackFrame(loop.endFrame, rate);
			if (!selection && endFrame > startFrame) await playback.request({ kind: 'setLoop', sessionId,
				enabled: loop.enabled, start: startFrame, end: endFrame });
			const select = selection && {
				start: from >= selection.startFrame && from < selection.endFrame ? from : selection.startFrame,
				end: selection.endFrame,
				...(band && { frequency: band }),
			};
			const cursor = clock || from < durationFrames ? from : 0;
			const origin = select?.start ?? (loop.enabled && (cursor < loop.startFrame || cursor >= loop.endFrame)
				? loop.startFrame : cursor);
			if (!select) await playback.request({ kind: 'seek', sessionId, frame: tracktionPlaybackFrame(origin, rate) });
			if (signal.aborted) return;
			await playback.setBrowserOutputDevice?.(engine.getOutputDeviceState().preferredDeviceId);
			await configureMonitoring(sessionId, rate, !clock && metronomeEnabled);
			let clocked: ClockedPlayback | undefined;
			if (clock && playback.startOnCaptureClock) {
				const { context, time, hook } = clock;
				try {
					await playback.startOnCaptureClock(sessionId, context, async latencyFrames => {
						pendingGraphLatency = latencyFrames;
						const frame = await confirmTracktionStartFrame(context, time, hook);
						signal.throwIfAborted();
						clocked = { context, time: frame / context.sampleRate, latencyFrames };
						return frame;
					}, signal);
					if (!clocked) throw new Error('Tracktion did not schedule playback on the capture clock.');
				} finally { pendingGraphLatency = undefined; }
			} else await startTracktionPlayback(playback, sessionId, select ?? undefined, signal);
			if (signal.aborted) { await playback.request({ kind: 'stop', sessionId }); return; }
			selectionRun = select && selection && { from: select.start, start: selection.startFrame, end: select.end };
			run = { state: 'playing', origin: run?.origin ?? origin, from: origin, rate, mode, ...(clocked && { clocked }) };
			workers.started(clocked?.context.sampleRate ?? current.sampleRate ?? engine.sampleRate);
			report(origin);
			publishState('playing');
			timer = setInterval(() => observe(sessionId), 50);
			return clocked;
		});
	}

	async function playOnCaptureClock(time: number, from: number, hook?: ClockedPlaybackStartHook, rate = 1,
		mode: PlaybackMode = 'normal'): Promise<number> {
		const { loop, durationFrames } = existing.state();
		if (!playback.startOnCaptureClock || !project || cut.position() !== null) {
			throw new Error('Tracktion cannot start playback on the recording clock.');
		}
		assertTracktionLoop(loop, rate);
		halt('paused');
		range = existing.range(null);
		run = null;
		existing.seek(from);
		const abort = start = new AbortController();
		try {
			const context = await engine.getAudioContext();
			abort.signal.throwIfAborted();
			if (!isTracktionHostedOutputRate(context.sampleRate)) {
				throw new Error('Tracktion cannot use this recording sample rate.');
			}
			if (!loop.enabled && from >= durationFrames) {
				return await confirmTracktionStartFrame(context, time, hook) / context.sampleRate;
			}
			const played = await beginPlayback(rate, mode, abort.signal, { context, time, hook });
			abort.signal.throwIfAborted();
			if (!played) throw new Error('Tracktion did not start playback on the recording clock.');
			return played.time;
		} finally { if (start === abort) start = null; }
	}

	async function playTimeline(rate: number, mode: PlaybackMode, playOptions?: EnginePlayAtSpeedOptions): Promise<void> {
		const signal = playOptions?.signal;
		if (!project || run?.state === 'playing' || signal?.aborted) return;
		transportRevision += 1;
		start?.abort();
		const abort = new AbortController();
		const cancel = () => abort.abort();
		start = abort;
		signal?.addEventListener('abort', cancel, { once: true });
		try { await beginPlayback(rate, mode, abort.signal); }
		catch (error) { if (!abort.signal.aborted) throw error; }
		finally {
			signal?.removeEventListener('abort', cancel);
			if (start === abort) start = null;
		}
	}

	const methods: Partial<EnginePublicApi> & EngineMixerParameterPreview & EngineRackEffectCommit & { isPreparingPlayback(): boolean } = {
		ownsTimelineAudio: true,
		isPreparingPlayback: () => start !== null || cut.preparing(),
		...tracktionTimelineRendering(() => project, () => existing.state().durationFrames, options,
			() => stagedSources?.project === project ? stagedSources?.buffers : undefined),
		...tracktionMidiAudition(playback),
		...createTracktionEditorEqControls(engine, playback, activePlayingEdit),
		configureRackEffect: createTracktionRackSettingsControl(engine, playback.sendRackEffectSettings ?? (command => playback.request(command)), activePlayingEdit),
		readDynamicsAnalysis: createTracktionDynamicsAnalysis(playback, activePlayingEdit),
		requiresRackEffectProjectSync: () => run?.state === 'playing' && active !== null,
		loadProject(next, buffers, settings) {
			replaceProject(next);
			const loaded = existing.load(next, buffers, settings);
			if (next?.sources?.length) playback.warmEngine?.();
			stagedSources = next && next.schemaVersion === undefined && buffers ? { project: next, buffers } : undefined;
			return loaded;
		},
		async applyProject(next, buffers, settings) {
			if (next !== project && !settings?.signal?.aborted && settings?.isCurrent?.() !== false) cut.discard();
			if (next && next !== project && run?.state === 'playing' && playback.refreshPlayingProject) {
				if (await refreshLiveEdit(next, buffers, settings)) return;
				if (settings?.signal?.aborted || settings?.isCurrent?.() === false) return;
			}
			const resume = !settings?.signal?.aborted && run?.state === 'playing' && next !== project
				&& next && project && next.id === project.id && next.sampleRate === project.sampleRate
				? { run, position, range, frequency } : null;
			if (resume) halt('paused');
			const applied = existing.apply(next, buffers, settings);
			const revision = transportRevision;
			await applied;
			if (settings?.signal?.aborted || settings?.isCurrent?.() === false) return;
			if (next?.sources?.length) playback.warmEngine?.();
			stagedSources = next && next.schemaVersion === undefined && buffers ? { project: next, buffers } : undefined;
			const resumeCurrent = revision === transportRevision ? resume : null;
			if (resumeCurrent) {
				project = next;
				existing.seek(resumeCurrent.position);
				range = existing.range(resumeCurrent.range);
				frequency = existing.frequency(resumeCurrent.frequency);
				run = { ...resumeCurrent.run, state: 'paused' };
				if (resumeCurrent.range && (!range || resumeCurrent.position >= range.endFrame)) {
					end('stopped', range?.endFrame ?? existing.position());
					return;
				}
				const { rate, mode } = resumeCurrent.run;
				try { await playTimeline(rate, mode, settings?.signal && { signal: settings.signal }); }
				catch (error) {
					if (project === next && run?.state === 'paused') end('stopped', resumeCurrent.position);
					throw error;
				}
			} else if (run || start) replaceProject(next);
			else project = next;
		},
		async play(playOptions) {
			if (!project || engine.getState().state === 'playing') return;
			finishScrub();
			if (playOptions?.onBeforeStart) {
				await playOnCaptureClock(0, existing.position(), playOptions.onBeforeStart);
				return;
			}
			const resume = !range && cut.resume();
			if (resume) return await resume;
			metronomeEnabled = playOptions?.clockedStart ?? metronomeEnabled;
			await playTimeline(1, 'normal', playOptions);
		},
		async playAtSpeed(rate, playOptions) {
			if (engine.getState().state === 'playing') return;
			finishScrub();
			cut.discard();
			if (!project) return;
			metronomeEnabled = playOptions?.clockedStart ?? metronomeEnabled;
			const speed = normalizePlayAtSpeedRate(rate, playOptions?.preservePitch);
			if (playOptions?.preservePitch) return await existing.speed(speed, playOptions);
			if (playOptions?.onBeforeStart) {
				await playOnCaptureClock(0, existing.position(), playOptions.onBeforeStart, speed, 'naive');
				return;
			}
			await playTimeline(speed, 'naive', playOptions);
		},
		setPlaybackMetronome(enabled) {
			metronomeEnabled = enabled;
			if (run?.state !== 'playing' || !active) return false;
			void configureMonitoring(active.sessionId, run.rate, enabled).catch(console.error);
			return true;
		},
		async setOutputDevice(deviceId) {
			const output = await existing.output(deviceId);
			if (run?.state === 'playing') await playback.setBrowserOutputDevice?.(output.preferredDeviceId);
			return output;
		},
		setPlaybackGain(value) {
			const gain = existing.gain(value);
			cut.setGain(gain);
			if (monitoring && active?.sessionId === monitoring.sessionId) {
				void configureMonitoring(monitoring.sessionId, monitoring.rate, monitoring.enabled).catch(console.error);
			}
			return gain;
		},
		async playAt(time, from = existing.position(), onBeforeStart) {
			finishScrub();
			return await playOnCaptureClock(Number(time) || 0, from, onBeforeStart);
		},
		getPlaybackGraphLatencyFrames: () => cut.clock()?.latencyFrames ?? pendingGraphLatency ?? (run?.state === 'playing' ? run.clocked?.latencyFrames : undefined) ?? existing.latency(),
		getPlaybackAudibleStartTime() {
			const clock = run?.state === 'playing' && run.clocked;
			return cut.clock()?.audibleStart ?? (clock ? clock.time + clock.latencyFrames / clock.context.sampleRate : existing.audibleStart());
		},
		requiresClockedRecordingResume: () => run?.clocked !== undefined,
		playCutPreview(selection) {
			return cut.play(selection, () => { finishScrub(); halt('paused'); run = null; range = existing.range(null); });
		},
		getCutPreviewSegments: cut.segments,
		scrub(frame, settings) {
			cut.discard();
			if (run || start) halt('paused');
			run = null;
			return existing.scrub(frame, settings);
		},
		endScrub: finishScrub,
		getPositionFrames: () => cut.position() ?? (run?.state === 'playing' ? position : existing.position()),
		subscribePosition(listener) { positionListeners.add(listener); return () => positionListeners.delete(listener); },
		subscribeState(listener) { stateListeners.add(listener); return () => stateListeners.delete(listener); },
		getState() {
			const snapshot = existing.state();
			return cut.state(snapshot) ?? (run ? { ...snapshot, state: run.state,
				playbackRate: run.rate, playbackMode: run.mode,
				...(run.mode === 'naive' && { playbackStartFrame: run.from, playbackEndFrame: snapshot.durationFrames }),
				...(selectionRun && { playbackStartFrame: selectionRun.from, playbackEndFrame: selectionRun.end }) } : snapshot);
		},
		configureMixerParameter: () => false,
		previewMixerParameter(address, value) {
			if (value === null) return automationPreview.restore(address);
			return run?.state === 'playing' && active ? automationPreview.set(active.sessionId, address, value) : false;
		},
		previewScheduledParameter(address, value) {
			return run?.state === 'playing' && active ? automationPreview.set(active.sessionId, address, value) : false;
		},
		restoreScheduledAutomationLane(lane) {
			const { address } = normalizeAutomationLaneV21(lane);
			return automationPreview.restore(address);
		},
		pause: () => halt('paused'),
		stop: () => halt('stopped'),
		seek(frame) {
			transportRevision += 1;
			const leavingPreview = cut.clock() !== undefined;
			cut.discard();
			scrubber.end();
			if (run?.state === 'paused') run = { ...run, origin: null };
			const next = existing.seek(selectionRun ? clampFrame(frame, selectionRun.start, selectionRun.end) : frame);
			if (leavingPreview) void playTimeline(1, 'normal').catch(console.error);
			if (run?.state === 'playing' && active) {
				report(next);
				void playback.request({ kind: 'seek', sessionId: active.sessionId, frame: tracktionPlaybackFrame(next, run.rate) }).catch(console.error);
			}
			return next;
		},
		setLoop(...loop) {
			const previous = existing.state().loop;
			const normalized = existing.loop(...loop);
			if (run?.state === 'playing' && active && normalized.endFrame > normalized.startFrame) {
				try { if (!selectionRun) assertTracktionLoop(normalized, run.rate); }
				catch (error) {
					existing.loop(previous);
					throw error;
				}
				void playback.request({ kind: 'setLoop', sessionId: active.sessionId,
					enabled: normalized.enabled, start: tracktionPlaybackFrame(normalized.startFrame, run.rate),
					end: tracktionPlaybackFrame(normalized.endFrame, run.rate) }).catch(console.error);
			}
			return normalized;
		},
		setPlayRange(next) { if (next) cut.discard(); return range = existing.range(next); },
		setPlaybackFrequencyRange(next) { return frequency = existing.frequency(next); },
		async dispose() {
			scrubber.end(false);
			halt('stopped');
			stagedSources = undefined;
			active = null;
			unsubscribe?.();
			unsubscribeLoss?.();
			unsubscribeReplacement?.();
			positionListeners.clear(); stateListeners.clear();
			try { await playback.dispose(); } finally { await existing.dispose(); }
		},
	};
	return Object.assign(engine, methods);
}
