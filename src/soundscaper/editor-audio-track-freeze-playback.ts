/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	classifyAudioTrackFreezeFreshnessV1,
	computeAudioTrackFreezeDigestsV1,
	normalizeAudioTrackFreezeV1,
	sameAudioTrackFreezeV1,
	type AudioTrackFreezeV1,
} from '../common/editor/audio-track-freeze-v21.ts';
import type { AudioDeliveryProjectionOptions, PlaybackProjectService, PreparedPlaybackActivation } from '../common/editor/controller/source/playback-project-service.ts';
import type { TransientAnalysisPcmStore } from '../common/editor/controller/analysis/transient-analysis-pcm-access.ts';
import { exactRecordIdIndex } from '../common/editor/exact-record-id-index.ts';
import { normalizeMixerGraphV21 } from '../common/editor/mixer-graph-v21.ts';
import { inheritTrackFolderMediaStateProjectionV12 } from '../common/editor/track-folder-media-runtime.ts';
import {
	SOUNDSCAPER_PROJECT_SCHEMA_FAMILY,
	isCurrentProjectSchemaIdentity,
} from '../common/editor/project-schema-identity.ts';
import {
	SOUNDSCAPER_AUDIO_TRACK_FREEZE_REQUIREMENT_ID_PREFIX,
	soundscaperAudioTrackFreezeRequirementId,
} from './editor-project-feature-requirements.ts';
import { createFreezeNativeStateMatcher, soundscaperFreezeNativeStateMatches } from './editor-audio-track-freeze-native-state.ts';
import { createFreezeSidechainCheck, soundscaperFreezeSidechainProblem } from './editor-audio-track-freeze-sidechain.ts';
import { createFreezeRackAutomationSelector, type FreezeRackAutomationSelector } from './editor-audio-track-freeze-automation.ts';
import { createFreezeTrackClipSelector, renderedFreezeClip, type FreezeTrackClipSelector } from './editor-audio-track-freeze-clips.ts';
import { createSoundscaperFreezeAdmissions, type FreezeAdmission } from './editor-audio-track-freeze-admissions.ts';
import { createSoundscaperFreezePreparations, completeFreezePlaybackActivation } from './editor-audio-track-freeze-preparation.ts';
import {
	createSoundscaperFreezePcmAccess, freezePcmSourceBinding,
	type FreezePcmAuthority, type VerifiedFreezePcm,
} from './editor-audio-track-freeze-pcm.ts';
import { createLegacyRecoveryModelWaveLookup, type LegacyModelWaveBitDepth } from './editor-project-recovery-model-wave.ts';

type DataRecord = Readonly<Record<string, unknown>>;

export interface VerifiedSoundscaperAudioTrackFreeze {
	readonly project: object;
	readonly trackId: string;
	readonly freeze: AudioTrackFreezeV1;
	readonly derivedSource: DataRecord;
	readonly sourceContentIdentities: readonly Readonly<{
		readonly sourceId: string;
		readonly contentSha256: string;
	}>[];
}

export type SoundscaperAudioTrackFreezeStatus = 'none' | 'fresh' | 'stale' | 'unknown';

export interface SoundscaperAudioTrackFreezePlaybackService extends PlaybackProjectService {
	readonly hashSourceContent: (
		projectId: string,
		source: DataRecord,
		signal?: AbortSignal,
		inputProject?: DataRecord,
	) => Promise<string>;
	readonly admitVerifiedFreeze: (request: VerifiedSoundscaperAudioTrackFreeze) => () => void;
	readonly getFreezeStatus: (
		project: object,
		trackId: string,
	) => SoundscaperAudioTrackFreezeStatus;
	readonly dispose: () => void;
}

type VerifiedFreezeRequest = VerifiedSoundscaperAudioTrackFreeze & { readonly legacyWaveDepths?: ReadonlyMap<string, LegacyModelWaveBitDepth> };

interface PreparedFreeze {
	readonly key: string;
	readonly previous: FreezeAdmission | undefined;
	readonly request: VerifiedFreezeRequest | null;
	readonly authorities: readonly FreezePcmAuthority[];
}

type SourceIndex = ReadonlyMap<unknown, DataRecord | null>;
type WaveDepthLookup = ReturnType<typeof createLegacyRecoveryModelWaveLookup>;

/** Add verified, fresh native freeze substitution around the common compatibility projector. */
export function createSoundscaperAudioTrackFreezePlaybackService(
	base: PlaybackProjectService,
	store: TransientAnalysisPcmStore,
): Readonly<SoundscaperAudioTrackFreezePlaybackService> {
	if (!base || typeof base.projectForPlayback !== 'function'
		|| typeof base.projectForAudioRenderedFallbackDelivery !== 'function'
		|| typeof base.projectForVideoRenderedFallbackDelivery !== 'function') {
		throw new TypeError('A complete Soundscaper playback service is required for freeze projection.');
	}
	const pcm = createSoundscaperFreezePcmAccess(store);
	const admissions = createSoundscaperFreezeAdmissions();
	const preparations = createSoundscaperFreezePreparations();
	return Object.freeze({
		prepareProjectForActivation,
		prepareProjectForPlayback,
		projectForActivationAdmission: projectForPlayback,
		projectForPlayback,
		projectForAudioRenderedFallbackDelivery,
		projectForVideoRenderedFallbackDelivery,
		hashSourceContent: pcm.hashSourceContent,
		admitVerifiedFreeze,
		getFreezeStatus,
		dispose,
	});

	async function prepareProjectForActivation<Project extends object>(
		project: Project,
		options: Readonly<{ readonly signal?: AbortSignal }> = {},
	): Promise<PreparedPlaybackActivation | void> {
		const inherited = await base.prepareProjectForActivation?.(project, options);
		return completeFreezePlaybackActivation(inherited, () => prepareNativeFreezes(project, options.signal, false));
	}

	async function prepareProjectForPlayback<Project extends object>(
		project: Project,
		options: Readonly<{ readonly signal?: AbortSignal }> = {},
	): Promise<boolean> {
		const baseChanged = await base.prepareProjectForPlayback?.(project, options);
		return await prepareNativeFreezes(project, options.signal, true) || baseChanged === true;
	}

	async function prepareNativeFreezes(project: object, signal: AbortSignal | undefined, keepVerified: boolean): Promise<boolean> {
		const candidate = dataRecord(project, 'Soundscaper freeze activation project');
		if (!isCurrentProjectSchemaIdentity(candidate, SOUNDSCAPER_PROJECT_SCHEMA_FAMILY)) return false;
		const projectId = stableId(candidate.id, 'Soundscaper freeze activation project');
		return preparations.run(projectId, signal, scope => checkFreezes(project, candidate, projectId, scope, keepVerified));
	}

	async function checkFreezes(project: object, candidate: DataRecord, projectId: string,
		signal: AbortSignal, keepVerified: boolean): Promise<boolean> {
		const tracks = collectFrozenTracks(candidate.tracks);
		if (!tracks.length) return false;
		const clipsForTrack = createFreezeTrackClipSelector(dataArray(candidate.clips, 'project.clips'));
		const sources = exactRecordIdIndex(dataArray(candidate.sources, 'project.sources'));
		const automationForTrack = createFreezeRackAutomationSelector(dataArray(candidate.automationLanes, 'project.automationLanes'));
		const verifyPcmInput = pcm.createInputVerifier(projectId, candidate, signal);
		let checkedPcmBodies = false;
		const verifyInput = (source: DataRecord) => {
			checkedPcmBodies = true;
			return verifyPcmInput(source);
		};
		const bitDepthFor = createLegacyRecoveryModelWaveLookup(candidate);
		const observed = new Map<string, FreezePcmAuthority | null>();
		const prepared: PreparedFreeze[] = [];
		const failed = new Map<string, FreezeAdmission>();
		for (const track of tracks) {
			let key: string | undefined, previous: FreezeAdmission | undefined;
			try {
				const trackId = stableId(track.id, 'frozen audio track');
				const freeze = normalizeAudioTrackFreezeV1(track.audioFreeze);
				key = admissionKey(trackId, freeze.derivedSourceId);
				previous = admissions.forProject(projectId)?.get(key);
				if (keepVerified && previous?.sourceAuthorities && sameAudioTrackFreezeV1(freeze, previous.freeze)
					&& identitiesMatchDescriptors(sources, previous, bitDepthFor)
					&& await pcm.sourcesAreCurrent(previous.sourceAuthorities, signal, observed)
					&& await pcm.linkedInputsAreCurrent(previous.sourceAuthorities, previous.sourceContentIdentities, sources, verifyInput)) {
					prepared.push({ key, previous, authorities: previous.sourceAuthorities, request: null });
					continue;
				}
				const derivedSource = exactRecordById(sources, freeze.derivedSourceId, 'derived source');
				checkedPcmBodies = true;
				const clips = clipsForTrack(track);
				const { identities, authorities, legacyWaveDepths } = await sourceIdentities(clips, sources, verifyInput);
				computeAudioTrackFreezeDigestsV1({
					sampleRate: candidate.sampleRate as number,
					renderStartFrame: freeze.renderStartFrame,
					renderFrameCount: freeze.renderFrameCount,
					track,
					clips,
					sourceContentIdentities: identities,
					automationLanes: automationForTrack(trackId),
					tempoMap: candidate.tempoMap ?? null,
				});
				const render = await pcm.verifySource(projectId, derivedSource, signal);
				const allAuthorities = Object.freeze([...authorities, render.authority]);
				prepared.push({ key, previous, authorities: allAuthorities,
					request: { project, trackId, freeze, derivedSource, sourceContentIdentities: identities, legacyWaveDepths } });
			} catch (error) {
				if (signal.aborted) throw signal.reason ?? error;
				if (key && previous) failed.set(key, previous);
			}
		}
		const publishable: PreparedFreeze[] = [];
		if (checkedPcmBodies) {
			// Confirm inputs and renders after all PCM reads, including earlier
			// tracks that shared the same editable source.
			observed.clear();
			for (const entry of prepared) {
				try {
					if (await pcm.sourcesAreCurrent(entry.authorities, signal, observed)) {
						if (entry.request) publishable.push(entry);
						continue;
					}
				} catch (error) { if (signal.aborted) throw signal.reason ?? error; }
				if (entry.previous) failed.set(entry.key, entry.previous);
			}
		}
		signal.throwIfAborted();
		let changed = false;
		for (const [key, previous] of failed) changed = admissions.remove(projectId, key, previous) || changed;
		for (const { key, previous, request, authorities } of publishable) if (request && admissions.forProject(projectId)?.get(key) === previous) {
			publishVerifiedFreeze(request, sources, authorities);
			changed = true;
		}
		return changed;
	}

	function projectForPlayback<Project extends object>(project: Project) {
		return addFreezeProjection(base.projectForPlayback(project), project);
	}

	function projectForAudioRenderedFallbackDelivery<Project extends object>(project: Project, options?: AudioDeliveryProjectionOptions) {
		const delivery = base.projectForAudioRenderedFallbackDelivery(project, options);
		return options?.useEditableClips ? delivery : addFreezeProjection(delivery, project);
	}

	function projectForVideoRenderedFallbackDelivery<Project extends object>(project: Project) {
		return addFreezeProjection(base.projectForVideoRenderedFallbackDelivery(project), project);
	}

	function addFreezeProjection<Result extends Readonly<{
		readonly project: object;
		readonly requiredAudioSourceIds: readonly string[];
	}>>(result: Result, canonicalProject: object): Result {
		const selected = selectFreshAdmissions(canonicalProject);
		if (!selected.length) return result;
		const projection = projectVerifiedFreezes(result.project, selected);
		return Object.freeze({
			...result,
			project: projection.project,
			requiredAudioSourceIds: Object.freeze([
				...new Set([...result.requiredAudioSourceIds, ...projection.sourceIds]),
			]),
		}) as Result;
	}

	function admitVerifiedFreeze(request: VerifiedSoundscaperAudioTrackFreeze): () => void {
		const project = dataRecord(request.project, 'verified freeze project');
		return publishVerifiedFreeze(request, exactRecordIdIndex(dataArray(project.sources, 'project.sources')));
	}

	function publishVerifiedFreeze(request: VerifiedFreezeRequest, sources: SourceIndex,
		sourceAuthorities: readonly FreezePcmAuthority[] | null = null): () => void {
		const project = dataRecord(request.project, 'verified freeze project');
		const projectId = stableId(project.id, 'verified freeze project');
		const trackId = stableId(request.trackId, 'verified frozen audio track');
		const freeze = normalizeAudioTrackFreezeV1(request.freeze);
		const derivedSource = dataRecord(request.derivedSource, 'verified freeze derived source');
		if (derivedSource.id !== freeze.derivedSourceId) {
			throw new RangeError('Verified freeze source identity does not match its freeze record.');
		}
		const derivedSourceContentSha256 = digest(
			derivedSource.contentSha256, 'verified freeze derived source',
		);
		const identities = snapshotIdentities(request.sourceContentIdentities);
		const bitDepthFor = createLegacyRecoveryModelWaveLookup(project);
		const sourceBindings = new Map(identities.map(({ sourceId }) => {
			const source = exactRecordById(sources, sourceId, 'verified freeze input source');
			const bitDepth = request.legacyWaveDepths ? request.legacyWaveDepths.get(sourceId) ?? null : bitDepthFor(source);
			return [sourceId, freezePcmSourceBinding(source, bitDepth)];
		}));
		sourceBindings.set(freeze.derivedSourceId, freezePcmSourceBinding(derivedSource));
		const key = admissionKey(trackId, freeze.derivedSourceId);
		const admission = Object.freeze({
			trackId, freeze, derivedSourceContentSha256, sourceBindings, sourceAuthorities,
			sourceContentIdentities: identities,
		});
		return admissions.admit(projectId, key, admission);
	}

	function selectFreshAdmissions(projectValue: object): readonly FreezeAdmission[] {
		const project = dataRecord(projectValue, 'freeze playback project');
		const entries = typeof project.id === 'string' ? admissions.forProject(project.id) : undefined;
		if (!entries || !isCurrentProjectSchemaIdentity(project, SOUNDSCAPER_PROJECT_SCHEMA_FAMILY)) return Object.freeze([]);
		const tracks = collectFrozenTracks(project.tracks);
		if (!tracks.length) return Object.freeze([]);
		let check: ReturnType<typeof createCurrentFreezeCheck> | undefined;
		const selected: FreezeAdmission[] = [];
		for (const track of tracks) {
			const trackId = stableId(track.id, 'freeze playback track');
			const freeze = normalizeAudioTrackFreezeV1(track.audioFreeze);
			const admission = entries.get(admissionKey(trackId, freeze.derivedSourceId));
			if (!admission || !sameAudioTrackFreezeV1(freeze, admission.freeze)) continue;
			check ??= createCurrentFreezeCheck(project, tracks.length > 1);
			if (check(track, freeze, admission) === 'fresh') selected.push(admission);
		}
		return Object.freeze(selected);
	}

	function getFreezeStatus(
		projectValue: object,
		trackIdValue: string,
	): SoundscaperAudioTrackFreezeStatus {
		try {
			const project = dataRecord(projectValue, 'freeze status project');
			if (!isCurrentProjectSchemaIdentity(project, SOUNDSCAPER_PROJECT_SCHEMA_FAMILY)) return 'unknown';
			const trackId = stableId(trackIdValue, 'freeze status track');
			let track: DataRecord | undefined;
			for (const value of arrayValue(project.tracks, 'project.tracks')) {
				const candidate = dataRecord(value, 'freeze status track');
				if (candidate.id !== trackId) continue;
				if (track) return 'unknown';
				track = candidate;
			}
			if (track?.type !== 'audio') return 'unknown';
			if (!Object.hasOwn(track, 'audioFreeze')) return 'none';
			const freeze = normalizeAudioTrackFreezeV1(track.audioFreeze);
			const projectId = stableId(project.id, 'freeze status project');
			const admission = admissions.forProject(projectId)?.get(admissionKey(trackId, freeze.derivedSourceId));
			if (!admission || !sameAudioTrackFreezeV1(freeze, admission.freeze)) return 'unknown';
			return createCurrentFreezeCheck(project, false)(track, freeze, admission);
		} catch {
			return 'unknown';
		}
	}

	async function sourceIdentities(
		clips: readonly DataRecord[],
		sources: SourceIndex,
		verifyInput: (source: DataRecord) => Promise<VerifiedFreezePcm>,
	): Promise<Readonly<{ identities: VerifiedSoundscaperAudioTrackFreeze['sourceContentIdentities'];
		authorities: readonly FreezePcmAuthority[]; legacyWaveDepths: ReadonlyMap<string, LegacyModelWaveBitDepth> }>> {
		const seen = new Set<string>();
		const identities: Array<Readonly<{ sourceId: string; contentSha256: string }>> = [];
		const authorities: FreezePcmAuthority[] = [];
		const legacyWaveDepths = new Map<string, LegacyModelWaveBitDepth>();
		for (const clip of clips) {
			const sourceId = stableId(clip.sourceId, `frozen track clip ${String(clip.id)} source`);
			if (seen.has(sourceId)) continue;
			seen.add(sourceId);
			const source = exactRecordById(sources, sourceId, 'frozen track source');
			const { contentSha256, authority, legacyWaveBitDepth } = await verifyInput(source);
			identities.push(Object.freeze({ sourceId, contentSha256 }));
			authorities.push(authority);
			if (legacyWaveBitDepth !== null) legacyWaveDepths.set(sourceId, legacyWaveBitDepth);
		}
		return { identities, authorities, legacyWaveDepths };
	}

	function dispose(): void {
		preparations.dispose();
		pcm.dispose();
		admissions.clear();
	}
}

function projectVerifiedFreezes(
	projectValue: object,
	admissions: readonly FreezeAdmission[],
): Readonly<{ readonly project: object; readonly sourceIds: readonly string[] }> {
	const project = dataRecord(projectValue, 'freeze playback projection');
	const byTrack = new Map(admissions.map((entry) => [entry.trackId, entry]));
	const tracks = dataArray(project.tracks, 'project.tracks');
	const currentClips = dataArray(project.clips, 'project.clips');
	const projectBin = isRecord(project.projectBin) ? project.projectBin : {};
	const reservedClipIds = new Set<string>();
	for (const clips of [currentClips, dataArray(projectBin.clips ?? [], 'project.projectBin.clips')]) {
		for (const { id } of clips) {
			if (typeof id === 'string' && id.startsWith(SOUNDSCAPER_AUDIO_TRACK_FREEZE_REQUIREMENT_ID_PREFIX)) reservedClipIds.add(id);
		}
	}
	const ownedClipIds = new Set<string>();
	const renderedClips: DataRecord[] = [];
	const projectedTracks = tracks.map((track) => {
		const trackId = typeof track.id === 'string' ? track.id : '';
		const admission = byTrack.get(trackId);
		if (!admission) return track;
		for (const value of arrayValue(track.clipIds, `frozen track ${trackId}.clipIds`)) {
			ownedClipIds.add(stableId(value, `frozen track ${trackId} clip`));
		}
		const baseId = `${soundscaperAudioTrackFreezeRequirementId(trackId)}clip`;
		let clipId = baseId;
		for (let index = 2; reservedClipIds.has(clipId); index += 1) clipId = `${baseId}-${String(index)}`;
		reservedClipIds.add(clipId);
		renderedClips.push(renderedFreezeClip(clipId, admission.freeze));
		const projected: Record<string, unknown> = {
			...track,
			clipIds: Object.freeze([clipId]),
			effectsActive: false,
			effects: Object.freeze([]),
		};
		delete projected.audioFreeze;
		return Object.freeze(projected);
	});
	const clips = Object.freeze([
		...currentClips.filter((clip) => !ownedClipIds.has(String(clip.id))),
		...renderedClips,
	]);
	const graph = normalizeMixerGraphV21(project.mixer);
	const removedEdgeIds = new Set<string>();
	const edges = graph.edges.filter(edge => {
		const target = edge.destination;
		if (target.kind !== 'effect-sidechain' || target.strip.kind !== 'track' || !byTrack.has(target.strip.id)) return true;
		removedEdgeIds.add(edge.id);
		return false;
	});
	const lanes = Object.freeze(dataArray(project.automationLanes, 'project.automationLanes').filter((lane) => {
		const address = isRecord(lane.address) ? lane.address : null;
		if (address?.kind === 'edge') return !removedEdgeIds.has(String(address.edgeId));
		const strip = address && isRecord(address.strip) ? address.strip : null;
		return address?.kind !== 'effect' || strip?.kind !== 'track' || !byTrack.has(String(strip.id));
	}));
	const mixer = edges.length === graph.edges.length ? graph : Object.freeze({ ...graph, edges: Object.freeze(edges) });
	// The input is the folder-media projection the playback service built, and its
	// trust is private: a spread carries the enumerable marker across and leaves
	// the trust behind, which makes the rebuilt document one the engine refuses on
	// load. Inheriting it is what says this derivation is the same projection with
	// the frozen renders swapped in.
	const rebuilt = Object.freeze({
		...project, tracks: Object.freeze(projectedTracks), clips, automationLanes: lanes, mixer,
	});
	return Object.freeze({
		project: inheritTrackFolderMediaStateProjectionV12(project, rebuilt),
		sourceIds: Object.freeze(admissions.map(({ freeze }) => freeze.derivedSourceId)),
	});
}

function identitiesMatchDescriptors(
	sources: SourceIndex,
	admission: FreezeAdmission,
	bitDepthFor: WaveDepthLookup,
): boolean {
	for (const [sourceId, binding] of admission.sourceBindings) {
		const source = sources.get(sourceId);
		if (!source) return false;
		const bitDepth = binding[5] === null ? null : bitDepthFor(source);
		if (!freezePcmSourceBinding(source, bitDepth).every((value, index) => value === binding[index])) return false;
	}
	if (sources.get(admission.freeze.derivedSourceId)?.contentSha256 !== admission.derivedSourceContentSha256) return false;
	return admission.sourceContentIdentities.every((identity) => {
		const declared = sources.get(identity.sourceId)?.contentSha256;
		return declared === undefined || declared === identity.contentSha256;
	});
}

function createCurrentFreezeCheck(project: DataRecord, multiple: boolean) {
	const clipsForTrack = createFreezeTrackClipSelector(dataArray(project.clips, 'project.clips'));
	const sources = multiple ? exactRecordIdIndex(dataArray(project.sources, 'project.sources')) : undefined;
	const automationForTrack = createFreezeRackAutomationSelector(dataArray(project.automationLanes, 'project.automationLanes'));
	const bitDepthFor = createLegacyRecoveryModelWaveLookup(project);
	const sidechainBlocked = multiple ? createFreezeSidechainCheck(project) : undefined;
	const nativeStateMatches = multiple ? createFreezeNativeStateMatcher(project) : undefined;
	return (track: DataRecord, freeze: AudioTrackFreezeV1, admission: FreezeAdmission) =>
		verifiedAdmissionStatus(project, track, clipsForTrack, sources ?? indexFreezeAdmissionSources(project.sources, admission), automationForTrack,
			freeze, admission, bitDepthFor, sidechainBlocked, nativeStateMatches);
}

function indexFreezeAdmissionSources(value: unknown, admission: FreezeAdmission): SourceIndex {
	const selected: DataRecord[] = [];
	for (const [index, entry] of arrayValue(value, 'project.sources').entries()) {
		const source = dataRecord(entry, `project.sources[${String(index)}]`);
		if (typeof source.id === 'string' && admission.sourceBindings.has(source.id)) selected.push(source);
	}
	return exactRecordIdIndex(selected);
}

function verifiedAdmissionStatus(
	project: DataRecord,
	track: DataRecord,
	clipsForTrack: FreezeTrackClipSelector,
	sources: SourceIndex,
	automationForTrack: FreezeRackAutomationSelector,
	freeze: AudioTrackFreezeV1,
	admission: FreezeAdmission,
	bitDepthFor: WaveDepthLookup,
	sidechainBlocked?: ReturnType<typeof createFreezeSidechainCheck>,
	nativeStateMatches?: ReturnType<typeof createFreezeNativeStateMatcher>,
): 'fresh' | 'stale' {
	try {
		if (sidechainBlocked?.(track) ?? soundscaperFreezeSidechainProblem(project, track)) return 'stale';
		if (!identitiesMatchDescriptors(sources, admission, bitDepthFor)) return 'stale';
		const clips = clipsForTrack(track);
		if (!(nativeStateMatches?.(track, clips) ?? soundscaperFreezeNativeStateMatches(project, track, clips))) return 'stale';
		const digests = computeAudioTrackFreezeDigestsV1({
			sampleRate: project.sampleRate as number,
			renderStartFrame: freeze.renderStartFrame,
			renderFrameCount: freeze.renderFrameCount,
			track,
			clips,
			sourceContentIdentities: admission.sourceContentIdentities,
			automationLanes: automationForTrack(admission.trackId),
			tempoMap: project.tempoMap ?? null,
		});
		return classifyAudioTrackFreezeFreshnessV1(freeze, digests).status === 'fresh'
			? 'fresh' : 'stale';
	} catch {
		return 'stale';
	}
}

function snapshotIdentities(value: readonly Readonly<{
	readonly sourceId: string;
	readonly contentSha256: string;
}>[]): readonly Readonly<{ readonly sourceId: string; readonly contentSha256: string }>[] {
	if (!Array.isArray(value) || value.length === 0) throw new RangeError('A verified freeze needs source identities.');
	const result = value.map((identity) => Object.freeze({
		sourceId: stableId(identity.sourceId, 'verified freeze source'),
		contentSha256: digest(identity.contentSha256, 'verified freeze source'),
	}));
	if (new Set(result.map(({ sourceId }) => sourceId)).size !== result.length) {
		throw new RangeError('Verified freeze source identities must be unique.');
	}
	return Object.freeze(result);
}

function admissionKey(trackId: string, sourceId: string): string {
	return `${trackId}\u0000${sourceId}`;
}

function exactRecordById(values: ReadonlyMap<unknown, DataRecord | null>, id: string, name: string): DataRecord {
	const match = values.get(id);
	if (!match) throw new ReferenceError(`${name} ${id} must exist exactly once.`);
	return match;
}

function collectFrozenTracks(value: unknown): readonly DataRecord[] {
	const tracks: DataRecord[] = [];
	arrayValue(value, 'project.tracks').forEach((candidate, index) => {
		const track = dataRecord(candidate, `project.tracks[${String(index)}]`);
		if (Object.hasOwn(track, 'audioFreeze')) tracks.push(track);
	});
	return tracks;
}

function dataArray(value: unknown, name: string): readonly DataRecord[] {
	return arrayValue(value, name).map((candidate, index) => dataRecord(candidate, `${name}[${String(index)}]`));
}

function arrayValue(value: unknown, name: string): readonly unknown[] {
	if (!Array.isArray(value)) throw new TypeError(`${name} must be an array.`);
	return value;
}
function dataRecord(value: unknown, name: string): DataRecord {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${name} must be an object.`);
	return value as DataRecord;
}

function isRecord(value: unknown): value is DataRecord {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stableId(value: unknown, name: string): string {
	if (typeof value !== 'string' || value.length === 0) throw new TypeError(`${name} ID must be nonempty.`);
	return value;
}

function digest(value: unknown, name: string): string {
	if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) {
		throw new TypeError(`${name} content digest must be lowercase SHA-256.`);
	}
	return value;
}
