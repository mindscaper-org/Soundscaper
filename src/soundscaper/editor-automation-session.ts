/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AutomationLanePositionV21, AutomationLaneV21 } from '../common/editor/automation-lane-v21.ts';
import {
	commitAutomationWriteModeV21,
	resolveAutomationWriteModeV21,
	type AutomationWriteCaptureSampleV21,
	type AutomationWriteModeV21,
	type AutomationWritePhaseV21,
} from '../common/editor/automation-write-mode-v21.ts';
import type { ParameterDescriptor } from '../common/editor/parameter-address.ts';
import { createStableId } from '../common/editor/stable-id.js';
import { nonNegativeFrame, normalizeControlValue, positiveSafeInteger, safeIncrement } from './editor-automation-control-value.ts';
import {
	appendAutomationCaptureSample,
	compareAutomationCapturePositions,
	createAutomationCaptureFrames,
	createAutomationGestureToken,
	matchesAutomationGestureToken,
} from './editor-automation-capture.ts';
import type {
	SoundscaperAutomationAuthority,
	SoundscaperAutomationGestureRelease,
	SoundscaperAutomationGestureToken,
	SoundscaperAutomationPreview,
	SoundscaperAutomationSessionPorts,
	SoundscaperAutomationSessionSnapshot,
	SoundscaperAutomationSession,
	SoundscaperAutomationTarget,
} from './editor-automation-session-types.ts';

export type {
	SoundscaperAutomationAuthority,
	SoundscaperAutomationGestureRelease,
	SoundscaperAutomationGestureToken,
	SoundscaperAutomationLaneSetCommand,
	SoundscaperAutomationPreview,
	SoundscaperAutomationSessionPorts,
	SoundscaperAutomationSessionSnapshot,
	SoundscaperAutomationSession,
	SoundscaperAutomationTarget,
} from './editor-automation-session-types.ts';
interface CaptureSession {
	readonly laneId: string;
	readonly mode: AutomationWriteModeV21;
	readonly lane: AutomationLaneV21;
	readonly descriptor: ParameterDescriptor;
	readonly projectId: string;
	readonly projectRevision: number;
	generation: number;
	readonly samples: AutomationWriteCaptureSampleV21[];
	readonly frames: ReturnType<typeof createAutomationCaptureFrames>;
	lastTransportFrame: number;
	trimAnchor: number;
	lastControlValue: number;
	phase: AutomationWritePhaseV21;
	gestureActive: boolean;
}

/**
 * Own the transient automation authoring lifecycle for exact-V21 Soundscaper.
 * The only document mutation is the injected complete-value lane command.
 */
export function createSoundscaperAutomationSession<Result = unknown>(
	ports: SoundscaperAutomationSessionPorts<Result>,
): SoundscaperAutomationSession<Result> {
	assertPorts(ports);
	let mode: AutomationWriteModeV21 = 'read';
	let laneId: string | null = null;
	let session: CaptureSession | null = null;
	let interruptedGesture: SoundscaperAutomationGestureToken | undefined;
	let generation = 0;
	let disposed = false;
	let committing = false;
	let known = authority(ports.captureAuthority());

	function getSnapshot(): SoundscaperAutomationSessionSnapshot {
		const phase = session?.phase ?? 'readback';
		return Object.freeze({
			mode,
			laneId,
			active: session !== null,
			gestureActive: session?.gestureActive ?? (interruptedGesture !== undefined),
			generation: session?.generation ?? generation,
			owner: resolveAutomationWriteModeV21(session?.mode ?? mode, phase).owner,
			capturePointCount: session?.samples.length ?? 0,
		});
	}

	function setMode(
		nextModeValue: AutomationWriteModeV21,
		nextLaneIdValue: string | null = laneId,
	): SoundscaperAutomationSessionSnapshot {
		assertActive();
		const nextMode = automationMode(nextModeValue);
		const nextLaneId = optionalLaneId(nextLaneIdValue);
		let current = nextMode === 'read' ? null : authority(ports.captureAuthority());
		let target = current ? assertWritableTarget(nextLaneId, current) : null;
		if (session && (nextMode !== mode || nextLaneId !== laneId)) {
			finishSession();
			if (current) {
				current = authority(ports.captureAuthority());
				if (current.readOnly || current.lockReadOnly) resetForAuthority(current, false);
				target = assertWritableTarget(nextLaneId, current);
			}
		}
		mode = nextMode;
		laneId = nextLaneId;
		if (!session && mode === 'write' && current && target && transportActive(current.transportState)) {
			session = createSession(target, current, mode, 'readback');
			known = current;
			appendSample(session, current, target.controlValue);
		}
		return getSnapshot();
	}

	function beginGesture(
		requestedLaneId: string | null = laneId,
		controlValue?: number,
	): SoundscaperAutomationGestureToken {
		assertActive();
		synchronize();
		const selectedLaneId = requiredLaneId(requestedLaneId);
		let start = readGestureStart(selectedLaneId, controlValue);
		if (session && laneId !== selectedLaneId) {
			finishSession();
			start = readGestureStart(selectedLaneId, controlValue);
		}
		const { current, target, value } = start;
		interruptedGesture = undefined;
		laneId = selectedLaneId;
		if (!session) session = createSession(target, current, mode, 'gesture');
		else session.generation = generation = safeIncrement(generation, 'automation gesture generation');
		session.phase = 'gesture';
		session.gestureActive = true;
		session.trimAnchor = value;
		appendSample(session, current, value);
		return createAutomationGestureToken(session);
	}

	function readGestureStart(selectedLaneId: string, controlValue?: number) {
		const current = authority(ports.captureAuthority());
		const target = assertWritableTarget(selectedLaneId, current, mode === 'read');
		if (mode !== 'read' && !transportActive(current.transportState)) {
			throw new Error('Automation capture requires an active transport.');
		}
		return { current, target, value: normalizeControlValue(controlValue ?? target.controlValue, target.descriptor) };
	}

	function previewGesture(
		gestureToken: SoundscaperAutomationGestureToken,
		controlValue: number,
		frame?: number,
	): SoundscaperAutomationPreview {
		assertActive();
		const activeSession = assertGesture(gestureToken);
		const currentAuthority = frameAuthority(frame);
		assertSessionAuthority(activeSession, currentAuthority);
		if (activeSession.mode !== 'read' && !transportActive(currentAuthority.transportState)) {
			synchronize();
			throw new Error('Automation capture requires an active transport.');
		}
		const value = normalizeControlValue(controlValue, activeSession.descriptor);
		const preview = appendSample(activeSession, currentAuthority, value);
		if (frame === undefined) activeSession.lastTransportFrame = currentAuthority.positionFrame;
		return preview;
	}

	function releaseGesture(
		gestureToken: SoundscaperAutomationGestureToken,
		controlValue?: number,
		frame?: number,
	): SoundscaperAutomationGestureRelease<Result> {
		assertActive();
		if (isInterruptedGesture(gestureToken)) {
			interruptedGesture = undefined;
			return Object.freeze({ owner: 'lane', committed: false, result: null });
		}
		const activeSession = assertGesture(gestureToken);
		const currentAuthority = frameAuthority(frame);
		assertSessionAuthority(activeSession, currentAuthority);
		if (activeSession.mode !== 'read' && !transportActive(currentAuthority.transportState)) {
			const result = synchronize(false);
			return Object.freeze({ owner: 'lane', committed: result !== null, result });
		}
		const value = normalizeControlValue(
			controlValue ?? activeSession.lastControlValue,
			activeSession.descriptor,
		);
		appendSample(activeSession, currentAuthority, value);
		activeSession.gestureActive = false;
		activeSession.phase = 'after-gesture';
		const owner = resolveAutomationWriteModeV21(activeSession.mode, 'after-gesture').owner;
		if (activeSession.mode === 'latch' || activeSession.mode === 'write') {
			return Object.freeze({ owner, committed: false, result: null });
		}
		const result = finishSession();
		return Object.freeze({ owner, committed: result !== null, result });
	}

	function cancelGesture(gestureToken?: SoundscaperAutomationGestureToken): boolean {
		assertActive();
		if (gestureToken ? isInterruptedGesture(gestureToken) : !session) {
			interruptedGesture = undefined;
			return false;
		}
		if (!session) return false;
		if (gestureToken) assertGesture(gestureToken);
		discardSession(true);
		return true;
	}

	function interruptCapture(): void {
		if (!session || session.mode === 'read') return;
		if (session.gestureActive) interruptedGesture = createAutomationGestureToken(session);
		// Seek and scrub replace the graph and its readback after this notification.
		discardSession(false);
	}

	function isInterruptedGesture(value: SoundscaperAutomationGestureToken): boolean {
		return interruptedGesture !== undefined && matchesAutomationGestureToken(value, interruptedGesture);
	}

	function synchronize(preserveStoppedPointer = true): Result | null {
		assertActive();
		const current = authority(ports.captureAuthority());
		if (committing) {
			known = current;
			return null;
		}
		const projectChanged = current.projectId !== known.projectId;
		const revisionChanged = current.projectRevision !== known.projectRevision;
		if (projectChanged || current.projectId === null) {
			resetForAuthority(current, true);
			return null;
		}
		if (current.readOnly || current.lockReadOnly || current.transportState === 'failed' || (session && revisionChanged)) {
			resetForAuthority(current, true);
			return null;
		}
		const target = laneId === null ? null : ports.resolveTarget(laneId);
		if (laneId !== null && (!target || target.locked)) {
			resetForAuthority(current, true);
			return null;
		}
		const wasRunning = transportActive(known.transportState);
		const running = transportActive(current.transportState);
		const rewound = current.positionFrame < known.positionFrame;
		known = current;
		if (!wasRunning && running && mode === 'write' && target) {
			if (target.lane.id !== laneId) throw new Error('Automation target resolution returned a different lane.');
			session = createSession(target, current, mode, 'readback');
			appendSample(session, current, target.controlValue);
			return null;
		}
		if (wasRunning && !running) return finishSession(preserveStoppedPointer);
		if (wasRunning && running && rewound && session && session.mode !== 'read') {
			discardSession(true);
			return null;
		}
		if (running && session && (
			session.mode === 'write'
			|| (session.mode === 'latch' && !session.gestureActive)
		)) {
			const last = session.samples.at(-1);
			const position = session.frames.position(current.positionFrame);
			const order = last ? compareAutomationCapturePositions(last.position, position) : -1;
			if (order > 0) {
				discardSession(true);
			} else if (order !== 0 || last?.phase !== session.phase || last.controlValue !== session.lastControlValue) {
				appendSample(session, current, session.lastControlValue, position);
			}
		}
		return null;
	}

	function resetProject(): void {
		assertActive();
		interruptedGesture = undefined;
		mode = 'read';
		laneId = null;
		discardSession(true);
		known = authority(ports.captureAuthority());
	}

	function dispose(): void {
		if (disposed) return;
		disposed = true;
		interruptedGesture = undefined;
		mode = 'read';
		laneId = null;
		discardSession(true);
	}

	function createSession(
		target: SoundscaperAutomationTarget,
		current: SoundscaperAutomationAuthority,
		captureMode: AutomationWriteModeV21,
		phase: AutomationWritePhaseV21,
	): CaptureSession {
		if (current.projectId === null || current.projectRevision === null) {
			throw new Error('Automation capture requires an exact current project.');
		}
		generation = safeIncrement(generation, 'automation gesture generation');
		const controlValue = normalizeControlValue(target.controlValue, target.descriptor);
		return {
			laneId: target.lane.id,
			mode: captureMode,
			lane: target.lane,
			descriptor: target.descriptor,
			projectId: current.projectId,
			projectRevision: current.projectRevision,
			generation,
			samples: [],
			frames: createAutomationCaptureFrames(target.lane, current),
			lastTransportFrame: current.positionFrame,
			trimAnchor: controlValue,
			lastControlValue: controlValue,
			phase,
			gestureActive: phase === 'gesture',
		};
	}

	function appendSample(
		activeSession: CaptureSession,
		current: SoundscaperAutomationAuthority,
		controlValue: number,
		position?: AutomationLanePositionV21,
	): SoundscaperAutomationPreview {
		const frame = current.positionFrame;
		const laneValue = activeSession.frames.evaluate(frame);
		const decision = resolveAutomationWriteModeV21(activeSession.mode, activeSession.phase);
		const trimDelta = controlValue - activeSession.trimAnchor;
		const previewValue = normalizeControlValue(decision.owner === 'control'
			? controlValue
			: decision.owner === 'trimmed-lane' ? laneValue + trimDelta : laneValue, activeSession.descriptor);
		if (decision.capture) {
			const sample = Object.freeze({
				id: createStableId('automation-capture'),
				position: position ?? activeSession.frames.position(frame),
				phase: activeSession.phase,
				laneValue,
				controlValue,
				trimDelta,
			});
			try {
				appendAutomationCaptureSample(activeSession.samples, sample);
			} catch (error) {
				discardSession(true);
				throw error;
			}
		}
		activeSession.lastControlValue = controlValue;
		const preview = Object.freeze({
			laneId: activeSession.laneId,
			mode: activeSession.mode,
			phase: activeSession.phase,
			owner: decision.owner,
			capture: decision.capture,
			frame,
			value: previewValue,
		});
		ports.preview?.(preview);
		return preview;
	}
	function finishSession(preservePointer = false): Result | null {
		const completed = session;
		if (!completed) return null;
		if (preservePointer && completed.gestureActive) interruptedGesture = createAutomationGestureToken(completed);
		session = null;
		let result: Result | null = null;
		let failed = false;
		let failure: unknown;
		let refreshAuthority = false;
		try {
			const current = authority(ports.captureAuthority());
			const rewound = transportActive(current.transportState)
				&& current.positionFrame < Math.max(known.positionFrame, completed.lastTransportFrame);
			const capture = !rewound && sessionAuthorityMatches(completed, current) ? commitAutomationWriteModeV21(
				completed.lane,
				completed.mode,
				completed.samples,
				{ descriptor: completed.descriptor, frameOptions: completed.frames.options },
			) : null;
			if (capture?.changed && capture.capture) {
				committing = true;
				refreshAuthority = true;
				result = ports.commit(Object.freeze({
					type: 'automation-lane/set',
					laneId: completed.laneId,
					expected: completed.lane as unknown as Readonly<Record<string, unknown>>,
					lane: capture.capture as unknown as Readonly<Record<string, unknown>>,
				}));
			}
		} catch (error) {
			failed = true;
			failure = error;
		}
		const cleanupFailures: unknown[] = [];
		if (refreshAuthority) {
			committing = false;
			try { known = authority(ports.captureAuthority()); } catch (error) { cleanupFailures.push(error); }
		}
		try { ports.restoreReadback?.(completed.lane, completed.projectId); } catch (error) { cleanupFailures.push(error); }
		if (failed && cleanupFailures.length) {
			throw new AggregateError([failure, ...cleanupFailures], 'Automation commit and readback cleanup failed.', { cause: failure });
		}
		if (failed) throw failure;
		if (cleanupFailures.length === 1) throw cleanupFailures[0];
		if (cleanupFailures.length > 1) {
			throw new AggregateError(cleanupFailures, 'automation session cleanup failed.');
		}
		return result;
	}

	function discardSession(restore: boolean): void {
		const discarded = session;
		session = null;
		if (restore && discarded) ports.restoreReadback?.(discarded.lane, discarded.projectId);
	}

	function resetForAuthority(current: SoundscaperAutomationAuthority, restore: boolean): void {
		interruptedGesture = undefined;
		mode = 'read';
		laneId = null;
		known = current;
		discardSession(restore);
	}

	function frameAuthority(frame?: number): SoundscaperAutomationAuthority {
		const current = authority(ports.captureAuthority());
		return frame === undefined ? current : Object.freeze({ ...current, positionFrame: nonNegativeFrame(frame) });
	}

	function assertWritableTarget(
		selectedLaneId: string | null,
		current: SoundscaperAutomationAuthority,
		allowReadOnly = false,
	): SoundscaperAutomationTarget {
		const id = requiredLaneId(selectedLaneId);
		if (!allowReadOnly && (current.readOnly || current.lockReadOnly)) {
			throw new Error('Automation capture requires writable project authority.');
		}
		const target = ports.resolveTarget(id);
		if (!target) throw new Error(`Automation lane ${id} is no longer available.`);
		if (!allowReadOnly && target.locked) throw new Error(`Automation lane ${id} belongs to a locked target.`);
		if (target.lane.id !== id) throw new Error('Automation target resolution returned a different lane.');
		return target;
	}

	function assertSessionAuthority(
		activeSession: CaptureSession,
		current: SoundscaperAutomationAuthority,
	): void {
		if (!sessionAuthorityMatches(activeSession, current)) {
			discardSession(true);
			throw new Error('Automation gesture authority changed.');
		}
	}

	function sessionAuthorityMatches(activeSession: CaptureSession, current: SoundscaperAutomationAuthority): boolean {
		if (current.projectId !== activeSession.projectId || current.projectRevision !== activeSession.projectRevision
			|| current.readOnly || current.lockReadOnly || current.transportState === 'failed') return false;
		const target = ports.resolveTarget(activeSession.laneId);
		return target?.lane.id === activeSession.laneId && !target.locked;
	}

	function assertGesture(gestureToken: SoundscaperAutomationGestureToken): CaptureSession {
		if (!session) throw new Error('An active automation gesture is required.');
		if (!matchesAutomationGestureToken(gestureToken, session)) throw new Error('The automation gesture generation is stale.');
		if (!session.gestureActive) throw new Error('The automation gesture is no longer active.');
		return session;
	}

	function assertActive(): void {
		if (disposed) throw new Error('The automation session coordinator is disposed.');
	}

	return Object.freeze({
		getSnapshot,
		setMode,
		beginGesture,
		previewGesture,
		releaseGesture,
		cancelGesture,
		isInterruptedGesture,
		interruptCapture,
		synchronize,
		synchronizePosition() {
			// Gesture modes waiting for input synchronize on state and document changes.
			if (session !== null || mode === 'write' || (mode === 'read' && laneId !== null)) synchronize();
		},
		resetProject,
		dispose,
	});
}

function assertPorts<Result>(ports: SoundscaperAutomationSessionPorts<Result>): void {
	if (!ports || typeof ports !== 'object'
		|| typeof ports.captureAuthority !== 'function'
		|| typeof ports.resolveTarget !== 'function'
		|| typeof ports.commit !== 'function') {
		throw new TypeError('Soundscaper automation session ports are required.');
	}
}

function authority(value: SoundscaperAutomationAuthority): SoundscaperAutomationAuthority {
	if (!value || typeof value !== 'object') throw new TypeError('Automation authority is required.');
	const projectId = value.projectId === null ? null : requiredLaneId(value.projectId);
	const projectRevision = value.projectRevision === null ? null : nonNegativeFrame(value.projectRevision);
	if (typeof value.readOnly !== 'boolean' || typeof value.lockReadOnly !== 'boolean') {
		throw new TypeError('Automation write authority flags must be boolean.');
	}
	if (typeof value.transportState !== 'string' || !value.transportState) {
		throw new TypeError('Automation transport state is required.');
	}
	const sampleRate = positiveSafeInteger(value.sampleRate, 'automation sample rate');
	return Object.freeze({
		projectId,
		projectRevision,
		readOnly: value.readOnly,
		lockReadOnly: value.lockReadOnly,
		transportState: value.transportState,
		positionFrame: nonNegativeFrame(value.positionFrame),
		sampleRate,
		...(value.tempoMap === undefined ? {} : { tempoMap: value.tempoMap }),
	});
}

function automationMode(value: unknown): AutomationWriteModeV21 {
	if (value !== 'read' && value !== 'trim' && value !== 'touch' && value !== 'latch' && value !== 'write') {
		throw new RangeError('Automation mode must be read, trim, touch, latch, or write.');
	}
	return value;
}

function optionalLaneId(value: unknown): string | null {
	return value === null || value === undefined ? null : requiredLaneId(value);
}

function requiredLaneId(value: unknown): string {
	if (typeof value !== 'string' || !value) throw new TypeError('An automation lane ID is required.');
	return value;
}

function transportActive(value: string): boolean {
	return value === 'playing' || value === 'recording';
}
