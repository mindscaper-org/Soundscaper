/* SPDX-License-Identifier: AGPL-3.0-only */

import { audioTrackFreezeRenderFingerprintV1 } from '../common/editor/audio-track-freeze-v21.ts';
import { isImmutableDataTree } from '../common/editor/immutable-data-tree.ts';
import type { SoundscaperProject } from './editor-project.ts';
import type { EditorProjectToken } from '../common/editor/controller/shared/lifecycle.ts';
import { createFreezeRackAutomationSelector } from './editor-audio-track-freeze-automation.ts';
import { soundscaperFreezeNativeStateDigest } from './editor-audio-track-freeze-native-state.ts';
import { soundscaperFreezeSidechainProblem } from './editor-audio-track-freeze-sidechain.ts';
import { arrayOrEmpty } from '../common/foundation/array-admission.ts';

type DataRecord = Readonly<Record<string, unknown>>;

export interface SoundscaperFreezeCurrencyController {
	readonly project: unknown;
	readonly captureProjectGeneration?: (projectId?: string | null) => EditorProjectToken;
	readonly assertProjectGeneration?: (token: EditorProjectToken) => void;
}

export interface SoundscaperFreezeTicket {
	readonly project: SoundscaperProject;
	readonly trackId: string;
	readonly fingerprint: string;
	readonly generation?: EditorProjectToken;
}

const matchedSnapshots = new WeakMap<SoundscaperFreezeTicket, SoundscaperProject>();

/** Content edits can preserve a render; closing and reopening its document cannot. */
export function captureSoundscaperFreezeProject(
	controller: SoundscaperFreezeCurrencyController,
	project: SoundscaperProject,
	trackId: string,
): SoundscaperFreezeTicket {
	return Object.freeze({
		project, trackId, fingerprint: soundscaperFreezeRenderFingerprint(project, trackId),
		...(!!(controller.captureProjectGeneration && controller.assertProjectGeneration) && { generation: controller.captureProjectGeneration(project.id) }),
	});
}

/**
 * Whether the document still says what the render was started against.
 *
 * Object identity answered a different question: every command publishes a new
 * document, so moving the selection during a freeze aborted it and rolled the
 * work back although nothing the render reads had changed. The fingerprint
 * states the render's own inputs, so an edit that touches them still stops the
 * freeze — and one that does not, does not.
 */
export function assertCurrentSoundscaperFreezeProject(
	controller: SoundscaperFreezeCurrencyController,
	ticket: SoundscaperFreezeTicket,
): void {
	if (ticket.generation) controller.assertProjectGeneration?.(ticket.generation);
	const current = controller.project as SoundscaperProject | undefined;
	if (current === ticket.project) return;
	if (current?.id !== ticket.project.id) {
		throw new DOMException('The audio freeze project changed.', 'AbortError');
	}
	if (matchedSnapshots.get(ticket) === current) return;
	if (currentFingerprint(current, ticket) !== ticket.fingerprint) {
		throw new DOMException('The audio freeze project changed.', 'AbortError');
	}
	// Each source and publication step may present the same immutable successor.
	if (Object.isFrozen(ticket) && Object.isFrozen(current) && isImmutableDataTree(current)) {
		matchedSnapshots.set(ticket, current);
	}
}

function currentFingerprint(
	project: SoundscaperProject,
	ticket: SoundscaperFreezeTicket,
): string | null {
	try {
		return soundscaperFreezeRenderFingerprint(project, ticket.trackId);
	} catch {
		// A track that is gone, locked out, or no longer readable is a change.
		return null;
	}
}

/** The fingerprint of everything the freeze render reads from one track. */
export function soundscaperFreezeRenderFingerprint(
	project: SoundscaperProject,
	trackId: string,
): string {
	const document = project as DataRecord;
	const track = records(document.tracks).find((candidate) => String(candidate.id) === trackId);
	if (!track) throw new ReferenceError(`Audio freeze track ${trackId} does not exist.`);
	if (track.locked === true) throw new RangeError(`Audio track ${trackId} is locked.`);
	const clipIds = new Set(
		(Array.isArray(track.clipIds) ? track.clipIds as readonly unknown[] : []).map(String),
	);
	const clips = records(document.clips).filter((clip) => clipIds.has(String(clip.id)));
	const sourceIds = new Set(clips.map(clip => String(clip.sourceId)));
	const sources = new Map<string, DataRecord>();
	for (const source of records(document.sources)) {
		const { id } = source;
		if (typeof id === 'string' && sourceIds.has(id)) sources.set(id, source);
	}
	const orderedSourceIds = [...sourceIds].sort();
	const rackAutomation = createFreezeRackAutomationSelector(records(document.automationLanes))(trackId);
	const fingerprint = audioTrackFreezeRenderFingerprintV1({
		sampleRate: Number(document.sampleRate),
		track,
		clips,
		sourceContentIdentities: orderedSourceIds.map((sourceId) => Object.freeze({
			sourceId,
			contentSha256: persistedContentDigest(sources.get(sourceId)),
		})),
		automationLanes: rackAutomation,
		tempoMap: document.tempoMap ?? null,
	});
	const bindings = orderedSourceIds.map(id => {
		const source = sources.get(id);
		return [source?.storageKey, source?.sampleRate, source?.frameCount, source?.channelCount, source?.chunkFrames];
	});
	return JSON.stringify([
		fingerprint, soundscaperFreezeSidechainProblem(document, track), bindings,
		soundscaperFreezeNativeStateDigest(document, track, clips),
	]);
}

/**
 * The digest the document states for a source, or a stand-in.
 *
 * The fingerprint compares two readings of the same document, so a source with
 * no persisted digest is compared as itself; the authoritative content check
 * happens at publication, where the bytes have actually been read.
 */
function persistedContentDigest(source: DataRecord | undefined): string {
	const digestValue = source?.contentSha256;
	return typeof digestValue === 'string' && /^[a-f0-9]{64}$/u.test(digestValue)
		? digestValue
		: '0'.repeat(64);
}

function records(value: unknown): readonly DataRecord[] {
	return (arrayOrEmpty(value) as readonly DataRecord[]);
}
