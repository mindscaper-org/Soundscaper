/* SPDX-License-Identifier: AGPL-3.0-only */

import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';

import { AUDIO_DEVICE_COPY_BY_LOCALE } from '../../common/i18n/audio-device-copy.js';
import { EDIT_COMMAND_COPY_BY_LOCALE } from '../../common/i18n/edit-command-copy.js';
import { RECORDING_RECOVERY_COPY } from '../../common/i18n/editor-recording-recovery-copy.ts';
import { PROJECT_COMMAND_COPY_BY_LOCALE } from '../../common/i18n/project-command-copy.js';
import { TRACK_COPY_BY_LOCALE } from '../../common/i18n/track-copy.js';
import { TRANSPORT_COPY_BY_LOCALE } from '../../common/i18n/transport-copy.js';
import type { TracktionAudioHosts } from '../tracktion-audio-device-contract.ts';
import {
	TRACKTION_AUTOMATION_PAGE_SIZE, type TracktionAutomationEdit, type TracktionAutomationPage, type TracktionAutomationParameter,
} from '../tracktion-automation-contract.ts';
import type { TracktionEffectInstallation, TracktionEffectPage, TracktionEffectSlot } from '../tracktion-effect-contract.ts';
import type {
	TracktionClipCommand, TracktionPasteCommand, TracktionProjectBridge, TracktionRangeCommand, TracktionTransportObservation,
} from '../tracktion-project-contract.ts';
import type { TracktionMixerEdit, TracktionTrackRouting } from '../tracktion-routing-contract.ts';
import { startTracktionPlayback } from '../tracktion-transport.ts';
import {
	readOpenedTracktionWorkspace, readTracktionWorkspace, readTracktionWorkspaceAfterClipEdit, readTracktionWorkspaceAfterHistoryEdit,
	readTracktionWorkspaceAfterSelection, readTracktionWorkspaceAfterTrackInsertion, readTracktionWorkspaceWithCachedTracks,
	type TracktionWorkspace,
} from '../tracktion-workspace.ts';
import { TracktionAudioSetupDialog } from './TracktionAudioSetupDialog.tsx';
import { TracktionAutomationDialog } from './TracktionAutomationDialog.tsx';
import { TracktionClipEditDialog } from './TracktionClipEditDialog.tsx';
import { TracktionDiscardChangesDialog, tracktionDiscardChangesMessage } from './TracktionDiscardChangesDialog.tsx';
import { TracktionEffectsDialog, tracktionEffectsTitle } from './TracktionEffectsDialog.tsx';
import { TracktionMixerDialog } from './TracktionMixerDialog.tsx';
import { TracktionPasteDialog } from './TracktionPasteDialog.tsx';
import { TracktionRangeEditDialog } from './TracktionRangeEditDialog.tsx';
import { TracktionTrackSelector } from './TracktionTrackSelector.tsx';
import { TracktionClipRows } from './tracktion-clip-display.tsx';
import { labelTracktionTrackChoices } from './tracktion-track-labels.ts';
import { useTracktionMenus } from './useTracktionMenus.ts';

const copy = PROJECT_COMMAND_COPY_BY_LOCALE.en;
const editCopy = EDIT_COMMAND_COPY_BY_LOCALE.en;
const trackCopy = TRACK_COPY_BY_LOCALE.en;
const transportCopy = TRANSPORT_COPY_BY_LOCALE.en;
type ProjectReplacement = Readonly<{ kind: 'open' | 'create' | 'archive' | 'legacyArchive' | 'close'; sessionId: string; revision: number }>;

export function TracktionEditor({ bridge, recordingInput = true, desktopAudioSetup = false, desktopEffects = false }: {
	readonly bridge: TracktionProjectBridge;
	readonly recordingInput?: boolean;
	readonly desktopAudioSetup?: boolean;
	readonly desktopEffects?: boolean;
}) {
	const [workspace, setWorkspace] = useState<TracktionWorkspace | null>(null);
	const [savedRevision, setSavedRevision] = useState<number | null>(null);
	const [transport, setTransport] = useState<TracktionTransportObservation | null>(null);
	const [busy, setBusy] = useState(false);
	const [status, setStatus] = useState('');
	const [failure, setFailure] = useState('');
	const [replacement, setReplacement] = useState<ProjectReplacement | null>(null);
	const [clipEdit, setClipEdit] = useState<TracktionClipCommand['kind'] | null>(null);
	const [rangeEdit, setRangeEdit] = useState<TracktionRangeCommand['kind'] | null>(null);
	const [pasteFrame, setPasteFrame] = useState<number | null>(null);
	const [hasClipboard, setHasClipboard] = useState(false);
	const [mixer, setMixer] = useState<TracktionTrackRouting | null>(null);
	const [automation, setAutomation] = useState<{
		parameter: TracktionAutomationParameter; offset: number; page: TracktionAutomationPage; selectedPointIndex: number | null;
	} | null>(null);
	const [audioSetup, setAudioSetup] = useState<TracktionAudioHosts | null>(null);
	const [effects, setEffects] = useState<{ slots: TracktionEffectSlot[]; catalog: readonly TracktionEffectInstallation[] | null } | null>(null);
	const pending = useRef(false);
	const transportProbe = useRef<Promise<void> | null>(null);
	const dirty = workspace !== null && workspace.project.revision !== savedRevision;
	const recording = transport?.recording === true;
	const playing = transport?.playing === true;
	const visibleStatus = recording ? 'Recording' : status || (playing ? 'Playing' : '');
	const { menuBar, menuGroup, closeMenus } = useTracktionMenus();
	const tracks = useMemo(() => labelTracktionTrackChoices(workspace?.tracks ?? [], trackCopy.track), [workspace?.tracks]);
	const trackOptions = useMemo(() => tracks.map((track) => <option key={track.id} value={track.id}>{track.name}</option>), [tracks]);
	const clips = workspace?.clips;
	const splittable = useMemo(() => clips?.filter((clip) => clip.end - clip.start > 1) ?? [], [clips]);

	useEffect(() => {
		if (!dirty && !recording) return;
		const onUnload = (event: BeforeUnloadEvent) => event.preventDefault();
		window.addEventListener('beforeunload', onUnload);
		return () => window.removeEventListener('beforeunload', onUnload);
	}, [dirty, recording]);

	const recoverMicrophone = useEffectEvent(() => {
		finishRecording(false);
	});
	useEffect(() => bridge.onRecordingInterrupted?.(() => recoverMicrophone()), [bridge]);

	const finishPlayback = useEffectEvent((sessionId: string, next: TracktionTransportObservation) => {
		if (workspace?.sessionId !== sessionId) return;
		setTransport(next);
		setStatus('Stopped');
	});
	useEffect(() => bridge.onPlaybackEnded?.((sessionId, next) => finishPlayback(sessionId, next)), [bridge]);

	const dismissLostProject = useEffectEvent((sessionId: string, message: string, clipboardRetained?: boolean) => {
		if (workspace?.sessionId !== sessionId) return;
		setWorkspace(null);
		setSavedRevision(null);
		setTransport(null);
		if (!clipboardRetained) setHasClipboard(false);
		setReplacement(null);
		setClipEdit(null);
		setRangeEdit(null);
		setPasteFrame(null);
		setMixer(null);
		setAutomation(null);
		setAudioSetup(null);
		setEffects(null);
		setStatus('');
		setFailure(message);
	});
	useEffect(() => bridge.onProjectLost?.((sessionId, message, retained) => dismissLostProject(sessionId, message, retained)), [bridge]);

	const observeNativeTransport = useEffectEvent((isCurrent: () => boolean) => {
		if (!workspace || pending.current || transportProbe.current) return;
		const probe = bridge.request({ kind: 'transportObservation', sessionId: workspace.sessionId }).then(async (next) => {
			const take = next.interruptedTake;
			const lostOutput = next.outputInterrupted && (next.recording || !next.playing) && !transport?.outputInterrupted;
			const stopped = transport?.playing && !next.playing && !next.recording;
			if ((!take && !lostOutput && !stopped) || !isCurrent() || pending.current) return;
			const updated = take?.itemId ? await readTracktionWorkspaceAfterClipEdit(bridge, workspace, take) : workspace;
			if (!isCurrent() || pending.current) return;
			setWorkspace(updated);
			setTransport(next);
			if (take) setStatus(take.itemId ? 'Recording added to the track' : 'No audio was recorded');
			else if (!next.recording) setStatus('Stopped');
			if (lostOutput) setFailure(AUDIO_DEVICE_COPY_BY_LOCALE.en.audioHostDeviceLost);
		}).catch((error: unknown) => {
			if (isCurrent() && !pending.current) setFailure(error instanceof Error ? error.message : String(error));
		});
		transportProbe.current = probe;
		void probe.finally(() => { transportProbe.current = null; });
	});
	useEffect(() => {
		if (!desktopAudioSetup || (!recording && !playing)) return;
		let mounted = true;
		const interval = window.setInterval(() => observeNativeTransport(() => mounted), 250);
		return () => {
			mounted = false;
			window.clearInterval(interval);
		};
	}, [desktopAudioSetup, recording, playing]);

	function run(work: () => Promise<void>): void {
		if (pending.current) return;
		pending.current = true;
		setBusy(true);
		setFailure('');
		setStatus('');
		closeMenus();
		// A desktop command shares the request channel with the transport status read.
		const probe = transportProbe.current;
		const result = probe ? probe.then(work) : work();
		void result.catch((error: unknown) => {
			setFailure(error instanceof Error ? error.message : String(error));
		}).finally(() => {
			pending.current = false;
			setBusy(false);
		});
	}

	function readTransport(sessionId: string): Promise<TracktionTransportObservation> {
		return desktopAudioSetup ? bridge.request({ kind: 'transportObservation', sessionId })
			: bridge.request({ kind: 'transportStatus', sessionId });
	}

	function replace(kind: ProjectReplacement['kind'], confirmed = false): void {
		if (pending.current || (replacement && !confirmed)) return;
		if (dirty && !confirmed) {
			if (window.self !== window.top) {
				closeMenus();
				menuBar.current?.querySelector('summary')?.focus();
				setReplacement({ kind, sessionId: workspace.sessionId, revision: workspace.project.revision });
				return;
			}
			if (!window.confirm(tracktionDiscardChangesMessage)) return;
		}
		run(async () => {
			if (kind === 'close') {
				if (!workspace) return;
				await bridge.request({ kind, sessionId: workspace.sessionId });
				setWorkspace(null);
				setTransport(null);
				setSavedRevision(null);
				return;
			}
			const opened = kind === 'archive' || kind === 'legacyArchive' ? await bridge.openArchive?.(kind === 'legacyArchive')
				: await bridge.request(kind === 'create' ? { kind, sampleRate: 48_000 } : { kind });
			if (!opened) return;
			const next = await readOpenedTracktionWorkspace(bridge, opened);
			setTransport(opened.transport ?? await readTransport(opened.sessionId));
			setWorkspace(next);
			if (opened.sessionId !== workspace?.sessionId) setSavedRevision(opened.initiallyUnsaved ? null : next.project.revision);
		});
	}

	function save(): void {
		if (!workspace) return;
		run(async () => {
			const result = await bridge.request({ kind: 'save', sessionId: workspace.sessionId, revision: workspace.project.revision });
			setSavedRevision(result.revision);
			setStatus(copy.projectSaved);
		});
	}

	function selectTrack(trackId: string): boolean {
		if (pending.current || !workspace || workspace.selectedTrack?.id === trackId) return false;
		const selectedTrack = workspace.tracks.find((track) => track.id === trackId);
		if (!selectedTrack) return false;
		run(async () => setWorkspace(await readTracktionWorkspaceAfterSelection(bridge, workspace, selectedTrack)));
		return true;
	}

	function importWave(): void {
		if (!workspace?.selectedTrack) return;
		const trackId = workspace.selectedTrack.id;
		const start = workspace.clips.reduce((end, clip) => Math.max(end, clip.end), 0);
		run(async () => {
			const result = await bridge.request({
				kind: 'import', sessionId: workspace.sessionId, revision: workspace.project.revision, trackId, start,
			});
			if (result) setWorkspace(await readTracktionWorkspaceAfterClipEdit(bridge, workspace, result));
		});
	}

	function editProject(kind: 'addTrack' | 'duplicateTrack' | 'undo' | 'redo'): void {
		if (!workspace) return;
		const trackId = workspace.selectedTrack?.id;
		const command = { sessionId: workspace.sessionId, revision: workspace.project.revision };
		const edit = kind === 'duplicateTrack' ? trackId && { ...command, kind, trackId }
			: kind === 'addTrack' ? { ...command, kind, name: `${trackCopy.audioTrack} ${workspace.tracks.length + 1}` }
				: { ...command, kind };
		if (!edit) return;
		run(async () => {
			const result = await bridge.request(edit);
			if (edit.kind === 'addTrack' || edit.kind === 'duplicateTrack') {
				setWorkspace(await readTracktionWorkspaceAfterTrackInsertion(bridge, workspace, result));
				return;
			}
			setWorkspace(await readTracktionWorkspaceAfterHistoryEdit(bridge, workspace, result));
			if (playing && (kind === 'undo' || kind === 'redo')) {
				const current = await readTransport(workspace.sessionId);
				if (!current.playing && !current.recording) {
					setTransport(await bridge.request({ kind: 'stop', sessionId: workspace.sessionId }));
					setStatus('Stopped');
					if (current.outputInterrupted) setFailure(AUDIO_DEVICE_COPY_BY_LOCALE.en.audioHostDeviceLost);
				}
			}
		});
	}

	function chooseClipEdit(kind: TracktionClipCommand['kind']): void {
		closeMenus();
		setFailure('');
		setClipEdit(kind);
	}

	function chooseRangeEdit(kind: TracktionRangeCommand['kind']): void {
		closeMenus();
		setFailure('');
		setRangeEdit(kind);
	}

	function showPaste(): void {
		if (!workspace || !transport) return;
		if (!playing) {
			closeMenus();
			setFailure('');
			setPasteFrame(transport.frame);
			return;
		}
		run(async () => {
			const current = await readTransport(workspace.sessionId);
			setPasteFrame(current.frame);
		});
	}

	function applyTimelineEdit(edit: TracktionClipCommand | TracktionRangeCommand | TracktionPasteCommand): void {
		if (!workspace) return;
		run(async () => {
			const result = await bridge.request({ ...edit, sessionId: workspace.sessionId, revision: workspace.project.revision });
			setClipEdit(null);
			setRangeEdit(null);
			setPasteFrame(null);
			if (edit.kind === 'copyRange' || edit.kind === 'cutRange') setHasClipboard(true);
			if (edit.kind === 'copyRange' || result.revision === workspace.project.revision) return;
			if ('clipId' in edit) {
				const target = 'trackId' in edit ? { trackId: edit.trackId } : undefined;
				const leavesSource = edit.kind === 'deleteClip' || (edit.kind === 'moveClip' && edit.trackId !== workspace.selectedTrack?.id);
				const changed = leavesSource ? { ...target, removedFromSource: edit.clipId } : target;
				setWorkspace(await readTracktionWorkspaceAfterClipEdit(bridge, workspace, result, changed));
				return;
			}
			if (edit.trackId !== null && (edit.kind !== 'pasteRange' || (edit.mode === 'overlap' && result.pastedClips))) {
				setWorkspace(await readTracktionWorkspaceAfterClipEdit(bridge, workspace, result, { trackId: edit.trackId }));
				return;
			}
			const selectedTrack = edit.trackId ?? workspace.selectedTrack?.id;
			setWorkspace(await readTracktionWorkspace(bridge, workspace, selectedTrack));
		});
	}

	function showMixer(): void {
		if (!workspace?.selectedTrack) return;
		const { sessionId, project: { revision }, selectedTrack: { id: trackId } } = workspace;
		run(async () => setMixer(await bridge.request({ kind: 'trackRouting', trackId, sessionId, revision })));
	}

	function applyMixer(edit: TracktionMixerEdit): void {
		if (!workspace?.selectedTrack) return;
		const trackId = workspace.selectedTrack.id;
		run(async () => {
			const result = await bridge.request({ ...edit, trackId, sessionId: workspace.sessionId, revision: workspace.project.revision });
			setMixer(null);
			setWorkspace(await readTracktionWorkspaceWithCachedTracks(bridge, workspace, result));
		});
	}

	function showAutomation(parameter: TracktionAutomationParameter = 'gainDb', offset = 0): void {
		if (!workspace?.selectedTrack) return;
		const { sessionId, project: { revision }, selectedTrack: { id: trackId } } = workspace;
		run(async () => {
			const page = await bridge.request({ kind: 'trackAutomation', sessionId, revision, trackId, parameter, offset });
			setAutomation({ parameter, offset, page, selectedPointIndex: null });
		});
	}

	function applyAutomation(edit: TracktionAutomationEdit): void {
		if (!workspace?.selectedTrack || !automation) return;
		const { sessionId, project: { revision }, selectedTrack: { id: trackId } } = workspace;
		run(async () => {
			const result = await bridge.request({ ...edit, sessionId, revision, trackId });
			const updated = await readTracktionWorkspaceWithCachedTracks(bridge, workspace, result);
			setWorkspace(updated);
			const { parameter } = edit;
			const selectedPointIndex = edit.kind === 'setAutomationPoint' && edit.index !== null
				&& updated.project.revision === result.revision && 'pointIndex' in result ? result.pointIndex : null;
			const removesLastPoint = edit.kind === 'removeAutomationPoint' && automation.page.nextOffset === null && automation.page.points.length === 1;
			let currentOffset = automation.offset;
			if (selectedPointIndex !== null) {
				currentOffset = Math.floor(selectedPointIndex / TRACKTION_AUTOMATION_PAGE_SIZE) * TRACKTION_AUTOMATION_PAGE_SIZE;
			} else if (removesLastPoint) {
				currentOffset = Math.max(0, automation.offset - TRACKTION_AUTOMATION_PAGE_SIZE);
			}
			const offset = edit.kind === 'clearAutomation' || updated.project.revision !== result.revision ? 0 : currentOffset;
			const page = await bridge.request({ kind: 'trackAutomation', sessionId, revision: updated.project.revision, trackId, parameter, offset });
			setAutomation({ parameter, offset, page, selectedPointIndex });
		});
	}

	function exportProject(format: 'archive' | 'render'): void {
		if (!workspace) return;
		const { sessionId, project: { revision } } = workspace;
		run(async () => {
			await bridge.request(format === 'archive' ? { kind: 'archive', sessionId, revision } : { kind: 'render', sessionId, revision });
		});
	}

	function showAudioSetup(): void {
		if (!workspace) return;
		const { sessionId } = workspace;
		run(async () => setAudioSetup(await bridge.request({ kind: 'audioHosts', sessionId })));
	}

	function controlPlayback(kind: 'play' | 'stop' | 'seek', withoutLoop?: true): void {
		if (!workspace) return;
		const { sessionId } = workspace;
		run(async () => {
			const next = kind === 'play' ? await startTracktionPlayback(bridge, sessionId, withoutLoop)
				: await bridge.request(kind === 'seek' ? { kind, sessionId, frame: 0 } : { kind, sessionId });
			setTransport(next);
			if (!next.playing) setStatus('Stopped');
		});
	}

	function startRecording(): void {
		if (!workspace?.selectedTrack) return;
		const trackId = workspace.selectedTrack.id;
		run(async () => {
			const next = await bridge.request({
				kind: 'startRecording', sessionId: workspace.sessionId, revision: workspace.project.revision,
				trackId, frame: transport?.frame ?? 0,
				...(transport?.loopOrPunchRecording ? { withoutLoopOrPunch: true } : {}),
			});
			setTransport(next);
			if (next.outputInterrupted) setFailure(AUDIO_DEVICE_COPY_BY_LOCALE.en.audioHostDeviceLost);
		});
	}

	function showEffects(): void {
		if (!workspace?.selectedTrack) return;
		const trackId = workspace.selectedTrack.id;
		run(async () => {
			const { sessionId, project: { revision } } = workspace;
			const slots: TracktionEffectSlot[] = [];
			let offset: number | null = 0;
			while (offset !== null) {
				const page: TracktionEffectPage = await bridge.request({ kind: 'offlineEffects', sessionId, revision, trackId, offset });
				slots.push(...page.slots);
				offset = page.nextOffset;
			}
			const catalog = desktopEffects ? await bridge.request({ kind: 'offlineEffectCatalog', sessionId }) : null;
			setEffects({ slots, catalog });
		});
	}

	function scanEffects(): void {
		if (!workspace || !effects) return;
		setEffects(null);
		run(async () => {
			const catalog = await bridge.request({ kind: 'scanOfflineEffects', sessionId: workspace.sessionId });
			setEffects({ slots: effects.slots, catalog });
		});
	}

	function editEffect(selection: { installationId: string } | { slotId: string }): void {
		if (!workspace?.selectedTrack) return;
		setEffects(null);
		const { sessionId, project: { revision }, selectedTrack: { id: trackId } } = workspace;
		run(async () => {
			const result = await bridge.request('installationId' in selection
				? { kind: 'addOfflineEffect', sessionId, revision, trackId, ...selection }
				: { kind: 'removeOfflineEffect', sessionId, revision, trackId, ...selection });
			setWorkspace(await readTracktionWorkspaceWithCachedTracks(bridge, workspace, result));
		});
	}

	function finishRecording(discard: boolean): void {
		if (!workspace) return;
		run(async () => {
			const result = await bridge.request({
				kind: 'finishRecording', sessionId: workspace.sessionId, revision: workspace.project.revision, discard,
			});
			setTransport(result.transport ?? await readTransport(workspace.sessionId));
			if (result.revision !== workspace.project.revision) {
				setWorkspace(result.itemId ? await readTracktionWorkspaceAfterClipEdit(bridge, workspace, result)
					: await readTracktionWorkspace(bridge, workspace, workspace.selectedTrack?.id));
			}
			setStatus(result.itemId ? 'Recording added to the track' : discard ? 'Recording discarded' : 'No audio was recorded');
		});
	}

	return <div className="tracktion-editor" data-audio-editor-bound="true">
		<nav ref={menuBar} aria-label="Application menu">
			<details name={menuGroup}>
				<summary>File</summary>
				<div>
					<button type="button" disabled={busy || recording} onClick={() => replace('create')}>{copy.newProject}</button>
					<button type="button" disabled={busy || recording} onClick={() => replace('open')}>{copy.openProject}</button>
					{bridge.openArchive && <button type="button" disabled={busy || recording} onClick={() => replace('archive')}>{copy.openTracktionArchive}</button>}
					{bridge.openArchive && <button type="button" disabled={busy || recording} onClick={() => replace('legacyArchive')}>{copy.openLegacySoundscaperProject}</button>}
					<button type="button" disabled={busy || recording || !workspace?.selectedTrack} onClick={importWave}>{copy.importAudio}</button>
					<button type="button" disabled={busy || recording || !workspace} onClick={save}>{copy.saveProject}</button>
					<button type="button" disabled={busy || recording || !workspace?.tracks.some((track) => track.clipCount > 0)} onClick={() => exportProject('render')}>{copy.exportTracktionMix}</button>
					<button type="button" disabled={busy || recording || !workspace} onClick={() => exportProject('archive')}>{copy.exportTracktionArchive}</button>
					<button type="button" disabled={busy || recording || !workspace} onClick={() => replace('close')}>{copy.closeProject}</button>
				</div>
			</details>
			<details name={menuGroup}>
				<summary>{editCopy.editControls}</summary>
				<div>
					<button type="button" disabled={busy || recording || !workspace} onClick={() => editProject('addTrack')}>{trackCopy.addTrack}</button>
					<button type="button" disabled={busy || recording || !workspace?.selectedTrack} onClick={() => editProject('duplicateTrack')}>{trackCopy.duplicateTrack}</button>
					<button type="button" disabled={busy || recording || splittable.length === 0} onClick={() => chooseClipEdit('split')}>{editCopy.tracktionSplitClip}</button>
					<button type="button" disabled={busy || recording || !workspace?.clips.length} onClick={() => chooseClipEdit('trim')}>{editCopy.tracktionTrimClip}</button>
					<button type="button" disabled={busy || recording || !workspace?.clips.length} onClick={() => chooseClipEdit('moveClip')}>{editCopy.tracktionMoveClip}</button>
					<button type="button" disabled={busy || recording || !workspace?.clips.length} onClick={() => chooseClipEdit('duplicateClip')}>{editCopy.tracktionDuplicateClip}</button>
					<button type="button" disabled={busy || recording || !workspace?.clips.length} onClick={() => chooseClipEdit('deleteClip')}>{editCopy.liftDelete}</button>
					<button type="button" disabled={busy || recording || !workspace?.selectedTrack} onClick={() => chooseRangeEdit('deleteRange')}>{editCopy.tracktionDeleteRange}</button>
					<button type="button" disabled={busy || recording || !workspace?.tracks.some((track) => track.clipCount > 0)} onClick={() => chooseRangeEdit('copyRange')}>{editCopy.copy}</button>
					<button type="button" disabled={busy || recording || !workspace?.tracks.some((track) => track.clipCount > 0)} onClick={() => chooseRangeEdit('cutRange')}>{editCopy.cut}</button>
					<button type="button" disabled={busy || recording || !workspace?.selectedTrack || !hasClipboard} onClick={showPaste}>{editCopy.paste}</button>
					<button type="button" disabled={busy || recording || !workspace?.selectedTrack} onClick={showMixer}>{trackCopy.mixer}</button>
					<button type="button" disabled={busy || recording || !workspace?.selectedTrack} onClick={() => showAutomation()}>{trackCopy.tracktionAutomation}</button>
					<button type="button" disabled={busy || recording || playing || !workspace?.selectedTrack} onClick={showEffects}>{tracktionEffectsTitle}</button>
					<button type="button" disabled={busy || recording || !workspace?.project.canUndo} onClick={() => editProject('undo')}>{editCopy.undo}</button>
					<button type="button" disabled={busy || recording || !workspace?.project.canRedo} onClick={() => editProject('redo')}>{editCopy.redo}</button>
				</div>
			</details>
			<details name={menuGroup}>
				<summary>{transportCopy.transport}</summary>
				<div>
					{desktopAudioSetup && <button type="button" disabled={busy || recording || !workspace || transport?.playing} onClick={showAudioSetup}>
						{AUDIO_DEVICE_COPY_BY_LOCALE.en.audioDevices}
					</button>}
					<button type="button" disabled={busy || recording || !workspace || transport?.playing} onClick={() => controlPlayback('play')}>
						{transportCopy.play}
					</button>
					{transport?.shortPlaybackLoop && <button type="button" disabled={busy || recording || transport.playing} onClick={() => controlPlayback('play', true)}>
						{transportCopy.playOnce}
					</button>}
					<button type="button" disabled={busy || (!recording && !transport?.playing)} onClick={() => {
						if (recording) finishRecording(false);
						else controlPlayback('stop');
					}}>
						{transportCopy.stop}
					</button>
					<button type="button" disabled={busy || recording || !workspace} onClick={() => controlPlayback('seek')}>
						{transportCopy.jumpStart}
					</button>
					{recordingInput && <button type="button" disabled={busy || recording || !workspace?.selectedTrack || transport?.playing} onClick={startRecording}>
						{transport?.loopOrPunchRecording ? transportCopy.recordWithoutLoopOrPunch : transportCopy.recordActiveTrack}
					</button>}
					{recording && <button type="button" disabled={busy} onClick={() => finishRecording(true)}>
						{RECORDING_RECOVERY_COPY.ordinaryRecoveryDiscard}
					</button>}
				</div>
			</details>
		</nav>
		{replacement && <TracktionDiscardChangesDialog onCancel={() => setReplacement(null)} onDiscard={() => {
			setReplacement(null);
			if (workspace?.sessionId === replacement.sessionId && workspace.project.revision === replacement.revision) replace(replacement.kind, true);
		}} />}
		{audioSetup && workspace && <TracktionAudioSetupDialog inventory={audioSetup} bridge={bridge} sessionId={workspace.sessionId}
			sampleRate={workspace.project.sampleRate} onDismiss={() => setAudioSetup(null)} />}
		{clipEdit && workspace?.selectedTrack && <TracktionClipEditDialog kind={clipEdit}
			tracks={tracks} sourceTrackId={workspace.selectedTrack.id} busy={busy} failure={failure}
			clips={clipEdit === 'split' ? splittable : workspace.clips} onApply={applyTimelineEdit}
			onDismiss={() => { setClipEdit(null); setFailure(''); }} />}
		{rangeEdit && workspace?.selectedTrack && <TracktionRangeEditDialog kind={rangeEdit} trackId={workspace.selectedTrack.id}
			busy={busy} failure={failure} onApply={applyTimelineEdit} onDismiss={() => { setRangeEdit(null); setFailure(''); }} />}
		{pasteFrame !== null && workspace?.selectedTrack && <TracktionPasteDialog trackId={workspace.selectedTrack.id} position={pasteFrame}
			busy={busy} failure={failure} onApply={applyTimelineEdit} onDismiss={() => { setPasteFrame(null); setFailure(''); }} />}
		{mixer && workspace?.selectedTrack && <TracktionMixerDialog track={workspace.selectedTrack} tracks={tracks}
			routing={mixer} busy={busy} failure={failure} onApply={applyMixer} onDismiss={() => { setMixer(null); setFailure(''); }} />}
		{automation && workspace?.selectedTrack && <TracktionAutomationDialog track={workspace.selectedTrack.name} {...automation}
			busy={busy} failure={failure} onPage={showAutomation} onEdit={applyAutomation} onDismiss={() => { setAutomation(null); setFailure(''); }} />}
		{effects && workspace?.selectedTrack && <TracktionEffectsDialog track={workspace.selectedTrack.name} {...effects}
			{...(effects.catalog ? { onScan: scanEffects } : {})}
			onAdd={(installationId) => editEffect({ installationId })} onRemove={(slotId) => editEffect({ slotId })} onDismiss={() => setEffects(null)} />}
		<main aria-busy={busy}>
			<h1>{workspace?.name ?? 'Soundscaper Tracktion'}</h1>
			{visibleStatus && <p role="status">{visibleStatus}</p>}
			{failure && !automation && !rangeEdit && !clipEdit && !mixer && pasteFrame === null && <p role="alert">{failure}</p>}
			{workspace && <>
				<TracktionTrackSelector label={trackCopy.track} value={workspace.selectedTrack?.id ?? ''} disabled={busy || recording}
					onSelect={selectTrack}>{trackOptions}</TracktionTrackSelector>
				<p>{workspace.clips.length} {workspace.clips.length === 1 ? 'clip' : 'clips'}</p>
				<ul aria-label="Audio clips">{workspace.selectedTrack && <TracktionClipRows trackId={workspace.selectedTrack.id} clips={workspace.clips} />}</ul>
			</>}
		</main>
	</div>;
}
