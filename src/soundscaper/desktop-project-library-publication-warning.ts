/* SPDX-License-Identifier: AGPL-3.0-only */

import { confirmFileSizeWarning, type FileSizeWarningOptions } from '../common/editor/controller/shared/file-size-warning.ts';
import { MAXIMUM_PROJECT_PUBLICATION_DOCUMENT_BYTES } from '../common/editor/project-publication-admission.ts';
import type { EditorProjectRuntimeProfile } from '../common/editor/project-runtime-profile.ts';
import type { ProjectPublicationStore } from '../common/editor/storage/project-publication-options.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { soundscaperProjectClone } from './editor-project-profile.ts';
import { snapshotSoundscaperDesktopProject } from './desktop-project-library-renderer-contract.ts';
import { allowedRecord, abortSignal } from './desktop-project-library-renderer-validation.ts';
import { snapshotSoundscaperDesktopStorePublication } from './desktop-project-library-store-publication.ts';

export interface SoundscaperDesktopRendererPublication extends FileSizeWarningOptions {
	readonly project: SoundscaperProject;
	readonly document: string;
	readonly documentByteLength: number;
	readonly documentSha256: string;
	readonly signal?: AbortSignal;
	readonly writeFence?: string;
	readonly expectedDocument?: SoundscaperProject;
}

const WARNING_FIELDS = ['signal', 'confirmFileSizeWarning', 'assertCurrent'] as const;
const DOCUMENT_APPROVALS = new WeakMap<NonNullable<FileSizeWarningOptions['confirmFileSizeWarning']>, Readonly<{
	profile: EditorProjectRuntimeProfile; sha256: string; byteLength: number; options: FileSizeWarningOptions;
}>>();
const PREPARED_PUBLICATIONS = new WeakMap<object, Readonly<{
	profile: EditorProjectRuntimeProfile; store: object; request: Readonly<SoundscaperDesktopRendererPublication>;
	expectedProject: SoundscaperProject | undefined;
}>>();

export async function admitSoundscaperDesktopStorePublication(
	store: ProjectPublicationStore, profile: EditorProjectRuntimeProfile, project: unknown, optionsValue: unknown = {},
): Promise<Readonly<FileSizeWarningOptions>> {
	const { snapshot, options } = await snapshotSoundscaperDesktopStorePublication(store, profile, project, optionsValue);
	return createSoundscaperDesktopDocumentApproval(profile, snapshot, options);
}

/** Holds the admitted snapshot privately until its renderer queues it. */
export async function prepareSoundscaperDesktopStorePublication(
	store: ProjectPublicationStore, profile: EditorProjectRuntimeProfile, project: unknown, optionsValue: unknown = {},
	conditional?: Readonly<{ expectedProject: unknown }>,
): Promise<object> {
	const expectedProject = conditional ? soundscaperProjectClone(profile, conditional.expectedProject) : undefined;
	const { snapshot, options } = await snapshotSoundscaperDesktopStorePublication(store, profile, project, optionsValue);
	const token = Object.freeze({});
	const approved = createSoundscaperDesktopDocumentApproval(profile, snapshot, options);
	const request = publicationFromSnapshot(snapshot, validatedOptions({ ...approved }));
	PREPARED_PUBLICATIONS.set(token, { profile, store, request, expectedProject });
	return token;
}

/** A conditional store save may supply its detached predecessor through the same publication token. */
export function snapshotSoundscaperDesktopExpectedProject(
	profile: EditorProjectRuntimeProfile, store: object, expectedValue: unknown, projectValue: unknown,
): SoundscaperProject {
	if (expectedValue === undefined && projectValue && typeof projectValue === 'object') {
		const prepared = PREPARED_PUBLICATIONS.get(projectValue);
		if (prepared?.profile === profile && prepared.store === store && prepared.expectedProject) return prepared.expectedProject;
	}
	return soundscaperProjectClone(profile, expectedValue);
}

export function soundscaperDesktopPublicationWarningOptions(value: unknown = {}): FileSizeWarningOptions {
	const raw = allowedRecord(value, [], WARNING_FIELDS, 'Soundscaper desktop publication options');
	return validatedOptions(raw);
}

/** Snapshot one closed request before the serialized renderer publication queue. */
export function rendererPublicationRequest(
	profile: EditorProjectRuntimeProfile,
	value: unknown,
	store?: object,
): Readonly<SoundscaperDesktopRendererPublication> {
	const raw = allowedRecord(value, ['project'], WARNING_FIELDS, 'Soundscaper desktop publication');
	const options = validatedOptions(raw);
	const project = raw.project;
	if (project && typeof project === 'object') {
		const prepared = PREPARED_PUBLICATIONS.get(project);
		if (prepared) {
			if (prepared.profile !== profile || prepared.store !== store || Object.keys(options).length > 0) {
				throw new Error('The prepared desktop publication changed its store or admission options.');
			}
			PREPARED_PUBLICATIONS.delete(project);
			return prepared.request;
		}
	}
	const snapshot = snapshotSoundscaperDesktopProject(profile, project);
	const approval = options.confirmFileSizeWarning && DOCUMENT_APPROVALS.get(options.confirmFileSizeWarning);
	if (approval && (approval.profile !== profile || approval.sha256 !== snapshot.sha256
		|| approval.byteLength !== snapshot.byteLength)) {
		throw new Error('The desktop document changed its exact store publication approval.');
	}
	return publicationFromSnapshot(snapshot, options);
}

function publicationFromSnapshot(
	snapshot: ReturnType<typeof snapshotSoundscaperDesktopProject>,
	options: ReturnType<typeof validatedOptions>,
): Readonly<SoundscaperDesktopRendererPublication> {
	return Object.freeze({ project: snapshot.project, document: snapshot.document,
		documentByteLength: snapshot.byteLength, documentSha256: snapshot.sha256, ...options });
}

/** A successful store admission authorizes only its matching renderer snapshot. */
export function createSoundscaperDesktopDocumentApproval(
	profile: EditorProjectRuntimeProfile,
	snapshot: Readonly<{ byteLength: number; sha256: string }>,
	options: FileSizeWarningOptions,
): Readonly<FileSizeWarningOptions> {
	const confirmation: NonNullable<FileSizeWarningOptions['confirmFileSizeWarning']> = async (warning) => {
		options.signal?.throwIfAborted(); options.assertCurrent?.();
		return warning.label === 'Project document'
			&& warning.thresholdBytes === MAXIMUM_PROJECT_PUBLICATION_DOCUMENT_BYTES
			&& warning.byteLength === snapshot.byteLength;
	};
	DOCUMENT_APPROVALS.set(confirmation, Object.freeze({ profile, sha256: snapshot.sha256, byteLength: snapshot.byteLength, options: Object.freeze({ ...options }) }));
	return Object.freeze({ signal: options.signal, assertCurrent: options.assertCurrent, confirmFileSizeWarning: confirmation });
}

/** Media admission uses the caller's presentation port, never document-only consent. */
export function soundscaperDesktopMediaWarningOptions(options: FileSizeWarningOptions): FileSizeWarningOptions {
	return options.confirmFileSizeWarning && DOCUMENT_APPROVALS.get(options.confirmFileSizeWarning)?.options || options;
}

/** Await the exact document decision before bridge admission or media reads. */
export async function admitSoundscaperDesktopPublication(request: SoundscaperDesktopRendererPublication): Promise<void> {
	await confirmFileSizeWarning(request.documentByteLength, MAXIMUM_PROJECT_PUBLICATION_DOCUMENT_BYTES,
		'Project document', request);
}

function validatedOptions(raw: Record<string, unknown>): Readonly<Omit<FileSizeWarningOptions, 'signal'> & { signal?: AbortSignal }> {
	for (const field of ['confirmFileSizeWarning', 'assertCurrent'] as const) {
		if (raw[field] !== undefined && typeof raw[field] !== 'function') {
			throw new TypeError(`Soundscaper desktop publication ${field} must be a function.`);
		}
	}
	const signal = raw.signal == null ? undefined : abortSignal(raw.signal);
	return Object.freeze({ ...(signal ? { signal } : {}),
		...(raw.confirmFileSizeWarning === undefined ? {} : { confirmFileSizeWarning: raw.confirmFileSizeWarning as FileSizeWarningOptions['confirmFileSizeWarning'] }),
		...(raw.assertCurrent === undefined ? {} : { assertCurrent: raw.assertCurrent as () => void }) });
}
