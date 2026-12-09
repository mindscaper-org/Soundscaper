/* SPDX-License-Identifier: AGPL-3.0-only */
import { canonicalJsonSha256 } from '../../../common/canonical-json-sha256.ts';
import type { PhotoLibraryExportJournalAccess, PhotoLibraryExportSidecarRequest, ReadPhotoExportSidecar } from '../../../common/editor/photo-library-session-port-v2.ts';
import type { ExecutePhotoDevelopV2 } from '../../../common/editor/controller/shared/photo-library-develop-workflow-v2.ts';
import type { ExecutePhotoDevelopCurrentV1 } from '../../../common/editor/controller/shared/photo-library-develop-workflow-current-v1.ts';
import type { PhotoRasterExportProfileV1 } from '../photo-raster-export-contract-v1.ts';
import { parsePhotoExportSidecarCurrentV1 } from '../../catalog/photo-export-sidecar-current-v1.ts';
import { parsePhotoExportSidecarV1 } from '../../catalog/photo-export-sidecar-v1.ts';
import { createPhotoCubeLutClosureV1 } from '../../catalog/photo-cube-lut-closure-v1.ts';
import { PhotoRasterExportJournalOwnerV1 } from '../../storage/photo-raster-export-journal-owner-v1.ts';
import { PhotoRasterExportJournalOwnerCurrentV1 } from '../../storage/photo-raster-export-journal-owner-current-v1.ts';
import { isPhotoRasterExportMemberCompleteV1, type PhotoRasterExportBindingV1 } from '../../storage/photo-raster-export-journal-v1.ts';
import { createPhotoRasterExportJournalForProfileV1 } from '../../storage/internal/photo-raster-export-journal-kernel-v1.ts';
import { capturePhotoRasterBatchSelection, type PhotoRasterBatchSelection, type PreparedPhotoRasterBatchSelection } from '../photo-raster-export-batch-selection.ts';
import { preparePhotoRasterBatchSelectionForProfileV1 } from './photo-raster-export-batch-selection-kernel-v1.ts';
import type { PhotoRasterExportBatchDestinations } from '../photo-raster-export-batch-queue.ts';
import type { PhotoRasterExportBatchV1 } from '../photo-raster-export-batch-v1.ts';
import { createPhotoRasterBatchDownloadDestinations } from '../photo-raster-export-batch-download-destinations.ts';
import { assertPhotoRasterJournalPlanForProfileV1, createPhotoRasterJournalDestinationsForProfileV1, PhotoRasterJournalDestinationErrorV1 } from './photo-raster-export-journal-destinations-kernel-v1.ts';
import { reconcilePhotoRasterExportBatchRecoveryForProfileV1, type PhotoRasterExportRecoveryEntryV1 } from './photo-raster-export-batch-recovery-kernel-v1.ts';
import { readClosedDomainRecord as record, readClosedDomainField as field, readClosedDomainArray as array } from '../../../common/foundation/closed-domain-value.ts';

/** Scalar provenance from a complete admitted saved Photo, not a body lease. */
export async function readPhotoRasterExportBindingForProfileV1(profile: PhotoRasterExportProfileV1, request: Readonly<PhotoLibraryExportSidecarRequest>, read: ReadPhotoExportSidecar, signal: AbortSignal, sidecarEnabled = false): Promise<Readonly<PhotoRasterExportBindingV1>> {
	if (profile !== 'legacy2' && profile !== 'current3') throw new TypeError('Unsupported photo journal binding profile.');
	const captured = Object.freeze({ catalogId: request.catalogId, photoId: request.photoId, versionId: request.versionId, expectedRevision: request.expectedRevision });
	signal.throwIfAborted(); const text = await read(captured, { signal }), sidecar = profile === 'current3' ? parsePhotoExportSidecarCurrentV1(text) : parsePhotoExportSidecarV1(text); signal.throwIfAborted();
	// Fingerprints cover normalized complete facts. The optional delivery owner
	// separately requires canonical text; legacy raster-only reads keep admission.
	if (sidecar.binding.catalogId !== captured.catalogId || sidecar.binding.photoId !== captured.photoId || sidecar.binding.revision !== captured.expectedRevision
		|| sidecar.version.id !== captured.versionId || sidecar.binding.activeVersionId !== captured.versionId) throw new Error('Photo export journal saved binding changed.');
	const closure = createPhotoCubeLutClosureV1(), develop = sidecar.version.develop;
	// The complete Current sidecar is admitted above. Only the private LUT ledger
	// sees its computation view; full recipe and sidecar fingerprints retain repairs.
	closure.addDevelop(develop.processVersion === 3 || develop.processVersion === 4 ? { processVersion: 2, effects: develop.effects,
		geometry: develop.geometry, masks: develop.masks, maskBindings: develop.maskBindings } : develop);
	return Object.freeze({ originalSha256: sidecar.original.contentSha256, recipeSha256: canonicalJsonSha256(sidecar.version.develop),
		lutSha256: Object.freeze(closure.finish().map(reference => reference.sha256)), ...(sidecarEnabled ? { sidecarSha256: canonicalJsonSha256(sidecar) } : {}) });
}
export interface PhotoRasterPersistedBatchOptionsV1 {
	readonly selection: readonly Readonly<PhotoRasterBatchSelection>[];
	readonly execute: ExecutePhotoDevelopV2;
	readonly readSidecar: ReadPhotoExportSidecar;
	readonly openJournal: (options: Readonly<{ signal: AbortSignal }>) => Promise<Readonly<PhotoLibraryExportJournalAccess>>;
	readonly signal: AbortSignal;
}
export interface PhotoRasterPersistedBatchOptionsCurrentV1 extends Omit<PhotoRasterPersistedBatchOptionsV1, 'execute'> {
	readonly execute: ExecutePhotoDevelopCurrentV1;
}
interface Options extends Omit<PhotoRasterPersistedBatchOptionsV1, 'execute'> {
	readonly execute: ExecutePhotoDevelopV2 | ExecutePhotoDevelopCurrentV1;
}
type JournalOwner = PhotoRasterExportJournalOwnerV1 | PhotoRasterExportJournalOwnerCurrentV1;
interface FreshSelection {
	readonly selection: Readonly<PreparedPhotoRasterBatchSelection>;
	readonly bindings: readonly Readonly<PhotoRasterExportBindingV1>[];
}
export interface PhotoRasterPersistedBatchPreparedV1 {
	readonly profile: PhotoRasterExportProfileV1;
	readonly options: Options;
	readonly owner: JournalOwner;
	readonly fresh: Readonly<FreshSelection> | null;
	readonly recovery: readonly Readonly<PhotoRasterExportRecoveryEntryV1>[];
	readonly verify: PhotoLibraryExportJournalAccess['verifyResources'];
}
/** Composition of existing journal, queue and download owners. It adds no
 * scheduler and acquires neither persisted handles nor automatic permission. */
export class PhotoRasterPersistedBatchKernelV1 {
	readonly #profile: PhotoRasterExportProfileV1;
	readonly #journal: JournalOwner;
	readonly #options: Options;
	readonly #verify: PhotoLibraryExportJournalAccess['verifyResources'];
	#fresh: Readonly<FreshSelection> | null;
	readonly recovery: readonly Readonly<PhotoRasterExportRecoveryEntryV1>[];
	protected constructor(state: PhotoRasterPersistedBatchPreparedV1) {
		if (state.profile !== 'legacy2' && state.profile !== 'current3') throw new TypeError('Unsupported photo persisted batch profile.');
		this.#profile = state.profile; this.#options = state.options; this.#journal = state.owner; this.#fresh = state.fresh;
		this.recovery = state.recovery; this.#verify = state.verify;
	}
	get journal() { return this.#journal.current; }
	get prepared() { return this.#fresh?.selection ?? null; }
	discardUnfinished(review: unknown): Promise<void> { this.#options.signal.throwIfAborted(); return this.#journal.discardUnfinished(review); }
	async prepareAfterDiscard(): Promise<void> {
		if (this.journal) throw new Error('Fresh export preparation requires the reviewed journal to be discarded.');
		const fresh = await prepareFreshSelection(this.#profile, this.#options, this.#journal.catalogId);
		this.#options.signal.throwIfAborted();
		this.#fresh = fresh;
	}
	protected static async prepareForProfileV1(profile: PhotoRasterExportProfileV1, options: Options): Promise<PhotoRasterPersistedBatchPreparedV1> {
		if (profile !== 'legacy2' && profile !== 'current3') throw new TypeError('Unsupported photo persisted batch profile.');
		options = captureOptions(options);
		const { signal, openJournal, readSidecar } = options;
		const access = await openJournal({ signal }); signal.throwIfAborted();
		const owner = profile === 'current3' ? new PhotoRasterExportJournalOwnerCurrentV1(access.settings, access.catalogId)
			: new PhotoRasterExportJournalOwnerV1(access.settings, access.catalogId);
		const verifyResources = access.verifyResources;
		if (typeof verifyResources !== 'function') throw new TypeError('Photo export journal requires joined resource verification.');
		const verify: PhotoLibraryExportJournalAccess['verifyResources'] = (...args) => Reflect.apply(verifyResources, access, args);
		try {
			const journal = await owner.load(); signal.throwIfAborted();
			// An unfinished journal is the sole source of recovery targets. The
			// menu's selection is used for a fresh plan after explicit discard.
			const fresh = journal && !journal.members.every(isPhotoRasterExportMemberCompleteV1)
				? null : await prepareFreshSelection(profile, options, access.catalogId, journal !== null);
			const current: { photoId: string; versionId: string; expectedRevision: number; binding: Readonly<PhotoRasterExportBindingV1> }[] = [];
			if (journal) for (const member of journal.members) {
				if (isPhotoRasterExportMemberCompleteV1(member)) continue;
				try { const binding = await readPhotoRasterExportBindingForProfileV1(profile, { catalogId: access.catalogId, ...member }, readSidecar, signal, Boolean(journal.sidecarEnabled)); current.push({ photoId: member.photoId, versionId: member.versionId, expectedRevision: member.expectedRevision, binding }); }
				catch { signal.throwIfAborted(); /* Missing/stale facts never authorize work. */ }
			}
			signal.throwIfAborted();
			return Object.freeze({ profile, options, owner, fresh, recovery: journal ? reconcilePhotoRasterExportBatchRecoveryForProfileV1(profile, journal, { catalogId: access.catalogId, members: current }) : Object.freeze([]), verify });
		} catch (error) { await owner.closeAndJoin(); throw error; }
	}
	/** Native ports and exact targets pin in the gesture, before the held CAS.
	 * A failed publication still owns and joins the acquired native retirement. */
	prepareFreshDestinations(plan: Readonly<PhotoRasterExportBatchV1>, runtime: unknown, filenameTemplate: string, replaceCompleted = false): Promise<Readonly<PhotoRasterExportBatchDestinations>> {
		this.#options.signal.throwIfAborted();
		const fresh = this.#fresh;
		if (!fresh || plan.members.length !== fresh.selection.members.length || plan.members.some((member, index) => {
			const original = fresh.selection.members[index]!;
			return member.photoId !== original.photoId || member.versionId !== original.versionId || member.expectedRevision !== original.expectedRevision || member.sourceFileName !== original.sourceFileName;
		})) throw new TypeError('Photo export plan differs from its captured selection.');
		if (this.journal && (!replaceCompleted || this.journal.members.some(member => !isPhotoRasterExportMemberCompleteV1(member)))) throw new TypeError('Existing export history requires explicit completed replacement.');
		if (this.journal?.batchId === plan.batchId) throw new TypeError('Completed replacement requires a different batch identity.');
		const value = createPhotoRasterExportJournalForProfileV1(this.#profile, plan, { catalogId: this.#journal.catalogId, filenameTemplate, bindings: plan.sidecarEnabled ? fresh.bindings : fresh.bindings.map(({ originalSha256, recipeSha256, lutSha256 }) => ({ originalSha256, recipeSha256, lutSha256 })) });
		const native = createPhotoRasterBatchDownloadDestinations(plan, runtime);
		return (async () => {
			try {
				if (replaceCompleted) await this.#journal.replaceCompleted(value); else await this.#journal.create(value);
				return await this.#destinations(plan, native, []);
			} catch (cause) {
				let cleanup: Readonly<{ cause: unknown }> | undefined;
				try { await native.retireAndJoin(); } catch (cause) { cleanup = Object.freeze({ cause }); }
				throw new PhotoRasterJournalDestinationErrorV1(cause, Object.freeze({ deliveries: Object.freeze([]), publicationFailures: Object.freeze([]) }), cleanup);
			}
		})();
	}
	prepareRecoveryDestinations(plan: Readonly<PhotoRasterExportBatchV1>, runtime: unknown, reviewedRetryJobIds: readonly string[]): Promise<Readonly<PhotoRasterExportBatchDestinations>> {
		this.#options.signal.throwIfAborted();
		assertPhotoRasterJournalPlanForProfileV1(this.#profile, plan, this.#journal);
		for (const member of plan.members) {
			const entry = this.recovery.find(entry => entry.member.jobId === member.jobId);
			if (!entry?.currentMatches || entry.disposition === 'already-committed' || entry.disposition === 'stale' || (entry.disposition === 'needs-review' && !reviewedRetryJobIds.includes(member.jobId))) throw new TypeError('Photo export recovery requires current facts and explicit uncertainty review.');
		}
		return this.#destinations(plan, createPhotoRasterBatchDownloadDestinations(plan, runtime), reviewedRetryJobIds);
	}
	async #destinations(plan: Readonly<PhotoRasterExportBatchV1>, native: Readonly<PhotoRasterExportBatchDestinations>, reviewed: readonly string[]): Promise<Readonly<PhotoRasterExportBatchDestinations>> {
		const verify = async (member: PhotoRasterExportBatchV1['members'][number], request: Parameters<PhotoRasterExportBatchDestinations['saveFile']>[1]) => {
			const signal = request.signal ? AbortSignal.any([this.#options.signal, request.signal]) : this.#options.signal, journal = this.#journal.current!;
			// After durable intent, both complete saved facts and real original/LUT
			// bodies are re-admitted immediately before either native delivery.
			const binding = await readPhotoRasterExportBindingForProfileV1(this.#profile, { catalogId: journal.catalogId, ...member }, this.#options.readSidecar, signal, Boolean(journal.sidecarEnabled));
			if (JSON.stringify(binding) !== JSON.stringify(journal.members.find(row => row.jobId === member.jobId)!.binding)) throw new Error('Photo export journal original, recipe, metadata or LUT changed before delivery.');
			await this.#verify({ catalogId: journal.catalogId, photoId: member.photoId, versionId: member.versionId, expectedRevision: member.expectedRevision }, { signal }); signal.throwIfAborted();
		};
		const verified = Object.freeze<PhotoRasterExportBatchDestinations>({ prepareSave: native.prepareSave, retireAndJoin: native.retireAndJoin,
			saveFile: async (member, request) => { await verify(member, request); return native.saveFile(member, request); },
			...(native.saveSidecar ? { saveSidecar: async (member: PhotoRasterExportBatchV1['members'][number], request: Parameters<PhotoRasterExportBatchDestinations['saveFile']>[1]) => { await verify(member, request); return native.saveSidecar!(member, request); } } : {}),
		});
		const joined = await createPhotoRasterJournalDestinationsForProfileV1(this.#profile, plan, this.#journal, () => verified, { reviewedRetryJobIds: reviewed });
		return Object.freeze({ prepareSave: joined.prepareSave, saveFile: joined.saveFile, ...(joined.saveSidecar ? { saveSidecar: joined.saveSidecar } : {}), retireAndJoin: joined.retireAndJoin });
	}
	closeAndJoin(): Promise<void> { return this.#journal.closeAndJoin(); }
}
async function prepareFreshSelection(profile: PhotoRasterExportProfileV1, options: Options, catalogId: string,
	showCompletedHistoryOnBindingFailure = false): Promise<Readonly<FreshSelection> | null> {
	const { execute, signal, readSidecar, selection } = options;
	signal.throwIfAborted();
	if (selection.length === 0) return null;
	const prepared = await preparePhotoRasterBatchSelectionForProfileV1(profile, selection, execute, signal);
	if (prepared.catalogId !== catalogId) throw new Error('Photo export journal catalog changed.');
	const reads = await Promise.allSettled(prepared.members.map(member => readPhotoRasterExportBindingForProfileV1(profile, { catalogId, ...member }, readSidecar, signal, true)));
	const bindings: Readonly<PhotoRasterExportBindingV1>[] = [];
	// Join every captured read before propagating a failed binding.
	for (const read of reads) {
		if (read.status === 'rejected') {
			if (!showCompletedHistoryOnBindingFailure) throw read.reason;
			signal.throwIfAborted();
			return null;
		}
		bindings.push(read.value);
	}
	signal.throwIfAborted();
	return Object.freeze({ selection: prepared, bindings: Object.freeze(bindings) });
}
function captureOptions(value: unknown): Readonly<Options> {
	const input = record(value, 'Photo persisted batch capabilities', ['selection', 'execute', 'readSidecar', 'openJournal', 'signal']);
	const selection = array(field(input, 'selection', 'batch'), 'Photo persisted batch selection', 0, 64);
	const signal = field(input, 'signal', 'batch') as AbortSignal; Reflect.apply(AbortSignal.prototype.throwIfAborted, signal, []);
	const method = <Method>(key: string): Method => {
		const fn = field(input, key, 'Photo persisted batch capability');
		if (typeof fn !== 'function') throw new TypeError('Photo persisted batch requires own callable capabilities.');
		return ((...args: unknown[]) => Reflect.apply(fn, value, args) as unknown) as Method;
	};
	return Object.freeze({ selection: selection.length ? capturePhotoRasterBatchSelection(selection) : Object.freeze([]), signal,
		execute: method<Options['execute']>('execute'), readSidecar: method<Options['readSidecar']>('readSidecar'), openJournal: method<Options['openJournal']>('openJournal') });
}
