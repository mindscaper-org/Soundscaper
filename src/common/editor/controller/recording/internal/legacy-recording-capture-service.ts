/* SPDX-License-Identifier: AGPL-3.0-only */

import { createLocalizedError } from '../../../../i18n/presentation-message.ts'; import { publishLocalizedStatus } from '../../../../i18n/presentation-message.ts'; import type {
	RecordingCaptureCommonRuntime,
	RecordingStartOptions,
	RecordingStartScope,
	RecordingSourceWriter,
} from '../recording-transaction-types.ts';
import { raceAbortablePromise } from '../../../../foundation/abort-race.ts';
import { isCurrentAssertion } from '../../shared/lifecycle.ts';
import type { RecordingCaptureControllerLike } from './recording-session-service.ts';
import {
	createSoundActivatedRecordingCaptureSession,
	type SoundActivatedRecordingCaptureSession,
} from './sound-activation/sound-activated-recording-capture-session.ts';
import { compactSoundActivationSegments } from './sound-activation/sound-activated-recording-chunk.ts';
import { recordingCapturePeakDb } from './recording-capture-channels.ts';
import { secondsToSampleFrame } from '../../../timeline-time.ts';
import { timedRecordingStopFrame } from '../recording-model.ts';
import { audibleRecordingStartTime, planRecordingStartTiming } from './recording-start-timing.ts';
import { projectDurationToCaptureFrames } from './recording-placement.ts';
import { recordingSourceAlignment } from './recording-source-alignment.ts';
import { assertRecordingTargetsUnlocked } from '../../../recording-target-admission.ts';
import { probeCaptureAudioInputChannelCount } from '../../../capture-audio-input-channel-probe.ts';
import { recordingCaptureFailure, type RecordingCaptureOutcome } from './recording-start-ownership.ts';
import { observeMediaInputInterruption, MediaInputLostError } from '../../shared/media-input-interruption.ts';

/**
 * Perform the browser-facing default-input capture transaction. Promise
 * ownership and start replacement remain the responsibility of
 * recording-session-service.
 */
export function createLegacyRecordingCaptureService(runtime: RecordingCaptureCommonRuntime) {
	const { state } = runtime;

	async function capture(
		options: RecordingStartOptions = {},
		scope: RecordingStartScope,
	): Promise<RecordingCaptureOutcome> {
		if (state.readOnly || state.recordingStarting || state.recorder) return 'cancelled';
		const project = runtime.getProject();
		const timedStartTimeMs = Number(options.timedStartTimeMs);
		const timedStart = Number.isFinite(timedStartTimeMs);
		const transportRate = options.transportRate ?? 1;
		const track = options.trackId
			? runtime.findTrack(project, options.trackId)
			: project.tracks.find((item) => item.armed) || null;
		if (!track) throw createLocalizedError(Error, { ['armTrackForRecording']: runtime.messages.armTrack }, 'armTrackForRecording');
		assertRecordingTargetsUnlocked([track]);
		state.recordingStarting = true;
		state.recordingFatalError = null;
		state.recordingDiscardRequested = false;
		runtime.publishDocumentSnapshot();
		let writer: RecordingSourceWriter | null = null;
		let recorder: RecordingCaptureControllerLike | null = null;
		let soundActivation: SoundActivatedRecordingCaptureSession | null = null;
		let playbackStarted = false;
		const ownsGeneration = () => scope.generation === state.recordingStartGeneration;
		const ownsStart = () => {
			if (!ownsGeneration()) return false;
			return isCurrentAssertion(() => scope.assertCurrent());
		};
		try {
			scope.assertCurrent();
			const sampleRate = runtime.projectSampleRate(project);
			let stream = runtime.capturePool.getHardware?.(runtime.defaultDeviceId) || null;
			if (options.reusePreparedInputsOnly
				&& (!stream || !runtime.recordingStreamIsLive(stream, 'device'))) {
				throw createLocalizedError(Error, { ['recordingPreparedInputClosed']: runtime.messages.preparedInputClosed }, 'recordingPreparedInputClosed');
			}
			if (!options.reusePreparedInputsOnly || !stream) stream = await raceAbortablePromise(runtime.capturePool.acquireHardware(runtime.defaultDeviceId, {
				channelCount: 2,
				sampleRate: runtime.recordingInputSampleRate?.() ?? sampleRate,
			}), scope.signal);
			scope.assertCurrent();
			if (!runtime.recordingStreamIsLive(stream, 'device')) throw new MediaInputLostError('The recording input disconnected before recording could start.');
			runtime.syncRecordingPoolSnapshot();
			if (!timedStart) {
				await runtime.beginPlaybackCachePreparation(project);
				scope.assertCurrent();
			}
			const context = await runtime.engine.getAudioContext();
			scope.assertCurrent();
			await Promise.all([context.resume(), runtime.soundActivation?.settled?.(scope.signal)]);
			scope.assertCurrent();
			await runtime.startMicrophoneMetering();
			scope.assertCurrent();
			const inputTrack = stream.getAudioTracks()[0];
			const trackSettings = inputTrack?.getSettings?.() || {};
			const channelCount = Math.min(2, trackSettings.channelCount === undefined
				? await probeCaptureAudioInputChannelCount(context, stream)
				: Number(trackSettings.channelCount) || 1);
			scope.assertCurrent();
			const captureSampleRate = context.sampleRate || sampleRate;
			const selection = options.punch ? options.punch.selection : runtime.activeSelection(project);
			await runtime.preflightStorage(
				captureSampleRate * channelCount * Float32Array.BYTES_PER_ELEMENT * 60,
				'recording', scope.signal,
			);
			scope.assertCurrent();
			const sourceId = runtime.createStableId('recording');
			const previewResampler = runtime.createPreviewResampler(captureSampleRate, sampleRate * transportRate, channelCount);
			const requestedStartFrame = options.punch?.startFrame ?? selection?.startFrame ?? runtime.engine.getPositionFrames();
			const automaticLatency = (context.baseLatency || 0)
				+ (context.outputLatency || 0)
				+ (Number(trackSettings.latency) || 0);
			const alignment = recordingSourceAlignment({ sampleRate, requestedStartFrame, transportRate,
				automaticLatencySeconds: automaticLatency, manualOffsetMs: state.latencyOffsetMs, selection });
			const { recordingStartFrame, sourceOffsetProjectFrames } = alignment;
			const sourceOffsetFrames = transportRate === 1 ? runtime.scaleFrames(sourceOffsetProjectFrames, sampleRate, captureSampleRate)
				: projectDurationToCaptureFrames(sourceOffsetProjectFrames, sampleRate, captureSampleRate, transportRate);
			// A gated selection would compact PCM and make punch/replace stretch it
			// over the exact deletion range. Keep the exact punch path ungated until
			// capture storage can represent discontinuous absolute source offsets.
			soundActivation = createSoundActivatedRecordingCaptureSession(
				selection ? undefined : runtime.soundActivation,
				{
					sourceKey: `device:${runtime.defaultDeviceId}`,
					kind: 'device',
					sampleRate: captureSampleRate,
					channelCount,
				},
				ownsStart,
				runtime.handleError,
				{ sourceOffsetFrames, timestampAtFrame: frame => runtime.currentTimeMs()
					+ (frame / captureSampleRate - context.currentTime) * 1_000 },
			);
			const persistedSourceOffsetProjectFrames = soundActivation.enabled
				? 0
				: sourceOffsetProjectFrames;
			const persistedSourceOffsetFrames = soundActivation.enabled ? 0 : sourceOffsetFrames;
			writer = await runtime.openSourceWriter(sourceId, {
				name: runtime.createRecordingName(),
				mimeType: 'audio/wav',
				sampleRate: captureSampleRate,
				channelCount,
				chunkFrames: runtime.sourceChunkFrames,
			}, { trackId: track.id, startFrame: recordingStartFrame,
				sourceOffsetFrames: persistedSourceOffsetFrames, sampleRate: captureSampleRate,
				...(transportRate === 1 ? {} : { transportRate }),
				selection: alignment.selection });
			scope.assertCurrent();
			const openedWriter = writer;
			const preview = runtime.createPreview({
				trackId: track.id,
				startFrame: recordingStartFrame,
				channelCount,
				framesToSkip: persistedSourceOffsetProjectFrames,
				timelineMode: soundActivation.enabled ? 'compacted' : 'continuous',
			});
			preview.activationTimestamps = soundActivation.activationTimestamps;
			const createdRecorder = await runtime.createRecorder({
				context,
				stream,
				channelCount,
				discreteChannels: false,
				monitor: state.monitoring,
				fixedStopFrame: options.timedEndTimeMs !== undefined,
				inputGain: state.recordingInputGain,
				onChunk: async (chunk) => {
					if (!ownsStart() || state.recorder !== recorder || state.recordingFinishing) return;
					const { channels } = chunk;
					const segments = soundActivation?.process(chunk) || [];
					const admittedChannels = compactSoundActivationSegments(segments);
					state.inputMeterDb = recordingCapturePeakDb(channels);
					if (admittedChannels[0]?.length) {
						await openedWriter.write(admittedChannels);
						scope.assertCurrent();
						if (state.recorder !== recorder || state.recordingFinishing) return;
						runtime.appendPreview(preview, previewResampler.push(admittedChannels));
					}
					runtime.updatePlayhead();
					runtime.publishRecordingPreview();
				},
				onError: (error) => {
					if (!ownsStart()) return;
					state.recordingFatalError = error;
					runtime.handleError(error);
					if (state.recorder && !state.recordingFinishing) {
						void runtime.stopRecording().catch(runtime.handleError);
					}
				},
				onState: (recordingState) => {
					if (recordingState === 'stopped' && ownsStart()
						&& state.recorder && !state.recordingFinishing) {
						soundActivation?.cancel();
						void runtime.finalizeRecording().catch(runtime.handleError);
					}
				},
			});
			recorder = soundActivation.wrapController(createdRecorder);
			scope.assertCurrent();
			if (!runtime.recordingStreamIsLive(stream, 'device')) throw new MediaInputLostError('The recording input disconnected while recording was being prepared.');
			state.recordingStartFrame = recordingStartFrame;
			state.recordingSourceOffsetFrames = persistedSourceOffsetFrames;
			state.recordingPreview = preview;
			state.recordingPreviews = [preview];
			state.recordingWriter = openedWriter;
			state.recordingStream = stream;
			state.recordingSourceId = sourceId;
			state.recordingTrackId = track.id;
			state.recordingSelection = alignment.selection;
			state.recordingResampler = previewResampler;
			state.recordingSampleRate = captureSampleRate;
			state.recordingTransportRate = options.transportRate;
			state.recorder = recorder;
			recorder.setInputGain(state.recordingInputGain);
			const timing = planRecordingStartTiming({
				project,
				timedStartTimeMs: timedStart ? timedStartTimeMs : null,
				currentTimeMs: runtime.currentTimeMs(),
				contextCurrentTime: context.currentTime,
				projectSampleRate: sampleRate,
				contextSampleRate: context.sampleRate, transportRate,
				requestedStartFrame,
				leadInEnabled: state.leadInRecording,
				leadInDurationSeconds: state.leadInDurationSeconds,
				createTimedRecordingPastError: () => createLocalizedError(
					RangeError,
					{ ['timedRecordingPast']: runtime.messages.timedRecordingPast },
					'timedRecordingPast',
				),
			});
			const { scheduledTime } = timing;
			const selectionProjectFrames = selection
				? selection.endFrame - recordingStartFrame + sourceOffsetProjectFrames
				: 0;
			const recorderSchedule = (contextStartTime: number) => {
				const startFrame = timing.captureStartFrame(contextStartTime);
				return {
					startFrame,
					stopFrame: timedRecordingStopFrame(startFrame, options, context.sampleRate) ?? (selection
						? startFrame + projectDurationToCaptureFrames(selectionProjectFrames, sampleRate, context.sampleRate, transportRate, 'enclosingEnd')
						: undefined),
				};
			};
			const interrupt = async (error: Error) => {
				if (ownsStart() && state.recorder && !state.recordingFinishing) {
					state.recordingFatalError = error;
					await runtime.stopRecording().catch(runtime.handleError);
				}
			};
			state.recordingCleanup = observeMediaInputInterruption({
				tracks: stream.getTracks?.() ?? stream.getAudioTracks(), context, onInterrupted: interrupt,
			});
			runtime.engine.setLoop(false);
			runtime.engine.seek(timing.seekFrame);
			if (timedStart) {
				recorder.start(recorderSchedule(scheduledTime));
				scope.assertCurrent();
			} else {
				let recorderArmed = false;
				const playbackStartTime = await runtime.engine.playAt(
					scheduledTime,
					timing.seekFrame,
					async (candidate) => {
						if (!recorder?.startConfirmed) throw new Error('The recorder cannot confirm its scheduled start.');
						const audible = audibleRecordingStartTime(candidate, scheduledTime,
							runtime.engine.getPlaybackGraphLatencyFrames?.() ?? 0, context.sampleRate);
						const schedule = recorderSchedule(audible);
						let confirmed = await recorder.startConfirmed(schedule);
						for (let attempt = 0; attempt < 4; attempt += 1) {
							const target = secondsToSampleFrame(context.currentTime + 0.08 * 2 ** attempt,
								context.sampleRate, 'enclosingEnd');
							if (confirmed.startFrame >= target) break;
							if (!recorder.rescheduleConfirmed) throw new Error('The recorder cannot move to a future start.');
							confirmed = await recorder.rescheduleConfirmed({ startFrame: target,
								stopFrame: schedule.stopFrame === undefined ? undefined : schedule.stopFrame + target - schedule.startFrame });
						}
						if (confirmed.startFrame <= secondsToSampleFrame(context.currentTime,
							context.sampleRate, 'enclosingEnd')) {
							throw new Error('The recorder could not confirm a future start.');
						}
						recorderArmed = true;
						playbackStarted = true;
						return candidate + (confirmed.startFrame - schedule.startFrame) / context.sampleRate;
					}, transportRate,
				);
				playbackStarted = true;
				scope.assertCurrent();
				if (!recorderArmed) recorder.start(recorderSchedule(audibleRecordingStartTime(
					playbackStartTime, scheduledTime,
					runtime.engine.getPlaybackGraphLatencyFrames?.() ?? 0, context.sampleRate,
				)));
				state.recordingPaused = false;
				publishLocalizedStatus(runtime.setStatus, runtime.messages.recording, { key: 'recording' });
				if (state.recordingKind === 'ordinary') runtime.rememberPunch?.(requestedStartFrame, selection, [track.id], options.transportRate);
				runtime.updateTransportState('recording');
			}
		} catch (error) {
			const handedOff = Boolean(recorder && (scope.isHandedOff?.(recorder) || !ownsGeneration() && state.recorder === recorder));
			if (playbackStarted && ownsStart()) {
				try { runtime.engine.pause(); } catch { /* Preserve the recording failure. */ }
			}
			if (ownsStart()) {
				state.recordingCleanup?.();
				state.recordingCleanup = null;
			}
			if (!handedOff) {
				soundActivation?.cancel();
				await Promise.resolve(recorder?.dispose?.({ stopTracks: false })).catch(() => undefined);
				await writer?.abort().catch(() => undefined);
			}
			if (ownsGeneration()) runtime.releaseUnretainedRecordingInputs();
			if (ownsStart()) {
				runtime.syncRecordingPoolSnapshot();
				state.recorder = null;
				state.recordingWriter = null;
				state.recordingStream = null;
				state.recordingResampler = null;
				state.recordingSampleRate = null;
				state.recordingTransportRate = undefined;
				state.recordingPreview = null;
				state.recordingPreviews = [];
				state.recordingPreviewLastPublishedAt = 0;
				state.recordingPaused = false;
			}
			return recordingCaptureFailure(error, handedOff, scope);
		} finally {
			if (ownsStart()) {
				state.recordingStarting = false;
				runtime.publishDocumentSnapshot();
			}
		}
		return 'recording';
	}

	return Object.freeze({ capture });
}
