/* SPDX-License-Identifier: AGPL-3.0-only */

import type { TemporaryProjectPruneResult } from '../common/editor/controller/document/project-file-saving-composition.ts';
import type { FileSizeWarningOptions } from '../common/editor/controller/shared/file-size-warning.ts';
import type { EditorProjectRuntimeProfile } from '../common/editor/project-runtime-profile.ts';
import { raceAbortablePromise, raceAbortableRead } from '../common/foundation/abort-race.ts';
import { scapeAbortReason, throwIfScapeAborted } from '../common/scape/abort.ts';
import { assertSoundscaperDesktopMediaPublicationCurrent } from './desktop-project-library-freeze-size-warning.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import {
	SoundscaperDesktopDeleteIntents,
	type SoundscaperDesktopDeleteIntent,
} from './desktop-project-library-delete-intents.ts';
import {
	snapshotSoundscaperDesktopProject,
	validateSoundscaperDesktopBundle,
	validateSoundscaperDesktopCatalogSnapshot,
	validateSoundscaperDesktopDeleteResult,
	validateSoundscaperDesktopProjectId,
	type SoundscaperDesktopBundleSnapshot,
	type SoundscaperDesktopCatalogSnapshot,
	type SoundscaperDesktopProjectSummary,
	type SoundscaperDesktopRendererBridge,
} from './desktop-project-library-renderer-contract.ts';
import {
	createSoundscaperDesktopDuplicateProject,
	createSoundscaperDesktopPublicationId,
	sameSoundscaperDesktopProject,
	validateSoundscaperDesktopDuplicateOptions,
	type SoundscaperDesktopCurrentWitness,
	type SoundscaperDesktopDuplicateOptions,
	type SoundscaperDesktopWitnessLedger,
} from './desktop-project-library-renderer-lifecycle.ts';
import {
	SoundscaperDesktopProjectLibraryCommittedError,
	SoundscaperDesktopProjectLibraryIndeterminateError,
} from './editor-project-recovery-evidence.ts';

export {
	SoundscaperDesktopProjectLibraryCommittedError,
	SoundscaperDesktopProjectLibraryIndeterminateError,
};

type ProjectReadAuthority = Pick<FileSizeWarningOptions, 'signal' | 'assertCurrent'>;
type ReconcileProject = (snapshot: Readonly<SoundscaperDesktopBundleSnapshot>, options?: ProjectReadAuthority) => Promise<SoundscaperProject>;

export interface SoundscaperDesktopRawShadowProjectStore {
	loadProject(projectId: string): PromiseLike<unknown> | unknown;
	readonly projectRepository: Readonly<{
		deleteExact(project: SoundscaperProject): PromiseLike<boolean> | boolean;
	}>;
}

export interface SoundscaperDesktopDuplicateAdmission {
	readonly source: SoundscaperProject;
	readonly signal?: AbortSignal | null;
	readonly assertCurrent?: () => void;
}

/** Exact main-catalog lifecycle over private renderer witnesses and a raw production shadow repository. */
export class SoundscaperDesktopRendererCatalog {
	readonly #profile: EditorProjectRuntimeProfile;
	readonly #store: SoundscaperDesktopRawShadowProjectStore;
	readonly #bridge: SoundscaperDesktopRendererBridge;
	readonly #ledger: SoundscaperDesktopWitnessLedger;
	readonly #intents: SoundscaperDesktopDeleteIntents;
	readonly #tombstones = new Map<string, SoundscaperDesktopDeleteIntent>();
	readonly #reconcile: ReconcileProject;
	#lastCatalog: Readonly<SoundscaperDesktopCatalogSnapshot> | undefined;

	constructor(options: Readonly<{
		profile: EditorProjectRuntimeProfile;
		store: SoundscaperDesktopRawShadowProjectStore;
		bridge: SoundscaperDesktopRendererBridge;
		ledger: SoundscaperDesktopWitnessLedger;
		intents: SoundscaperDesktopDeleteIntents;
		reconcile: ReconcileProject;
	}>) {
		this.#profile = options.profile;
		this.#store = options.store;
		this.#bridge = options.bridge;
		this.#ledger = options.ledger;
		this.#intents = options.intents;
		this.#reconcile = options.reconcile;
	}

	async listProjects(options?: ProjectReadAuthority): Promise<readonly Readonly<SoundscaperDesktopProjectSummary>[]> {
		return (await this.observeCatalog(options)).projects;
	}

	async observeCatalog(options: ProjectReadAuthority = {}) {
		assertSoundscaperDesktopMediaPublicationCurrent(options);
		const raw = await raceAbortableRead(() => this.#bridge.listProjects(), options.signal ?? undefined, 'immediate');
		assertSoundscaperDesktopMediaPublicationCurrent(options);
		const snapshot = this.#admitCatalog(raw);
		this.#ledger.observeCatalog(snapshot);
		return snapshot;
	}

	#admitCatalog(raw: unknown) {
		const snapshot = validateSoundscaperDesktopCatalogSnapshot(raw, this.#lastCatalog);
		this.#lastCatalog = snapshot;
		return snapshot;
	}

	async readProject(projectId: string, options: ProjectReadAuthority = {}, exactMetadataRevision?: number): Promise<SoundscaperProject | null> {
		const signal = options.signal ?? undefined;
		const assertCurrent = () => { throwIfScapeAborted(signal); options.assertCurrent?.(); };
		const readBundle = () => raceAbortablePromise(this.#bridge.readProjectBundle(projectId), signal, scapeAbortReason);
		assertCurrent();
		let raw = await readBundle();
		assertCurrent();
		let minimumMetadataRevision = 0;
		if (raw === null) {
			if (exactMetadataRevision !== undefined) return null;
			const catalogReply = await raceAbortablePromise(this.#bridge.listProjects(), signal, scapeAbortReason);
			assertCurrent();
			const catalog = this.#admitCatalog(catalogReply);
			if (!catalog.projects.some(({ id }) => id === projectId)) {
				this.#ledger.rememberAbsent(projectId, catalog.metadataRevision);
				return null;
			}
			// Another session can publish after the bundle read sampled an empty slot.
			minimumMetadataRevision = catalog.metadataRevision;
			raw = await readBundle();
			assertCurrent();
			if (raw === null) {
				throw new Error('The desktop project bundle is absent from a catalog that still owns it.');
			}
		}
		const snapshot = validateSoundscaperDesktopBundle(this.#profile, raw, projectId);
		if (exactMetadataRevision !== undefined && snapshot.bundle.metadataRevision !== exactMetadataRevision) return null;
		if (snapshot.bundle.metadataRevision < minimumMetadataRevision) {
			throw new Error('The desktop project bundle predates its catalog entry.');
		}
		const project = await this.#reconcile(snapshot, options);
		assertCurrent();
		this.#ledger.rememberCurrent(snapshot);
		return project;
	}

	async confirmUnchangedSave(
		witness: SoundscaperDesktopCurrentWitness,
		request: Pick<FileSizeWarningOptions, 'signal' | 'assertCurrent'> & Readonly<{ project: SoundscaperProject }>,
	): Promise<SoundscaperProject> {
		if (witness.verifiedMetadataRevision === witness.expectedMetadataRevision) {
			this.#ledger.restoreCurrent(witness, witness.expectedMetadataRevision);
			return request.project;
		}
		// A catalog summary can have the same project ID and revision after recreation.
		const projectId = String(witness.project.id);
		const signal = request.signal ?? undefined;
		const raw = await raceAbortableRead(() => this.#bridge.readProjectBundle(projectId), signal, 'immediate');
		signal?.throwIfAborted();
		request.assertCurrent?.();
		const snapshot = raw === null ? null : validateSoundscaperDesktopBundle(this.#profile, raw, projectId);
		if (!snapshot || snapshot.bundle.project.id !== witness.entryId
			|| snapshot.bundle.project.sha256 !== witness.expectedProject.projectSha256
			|| snapshot.bundle.metadataRevision < witness.expectedMetadataRevision) {
			throw new Error('The desktop project changed before confirming an unchanged save.');
		}
		const metadataRevision = snapshot.bundle.metadataRevision;
		this.#ledger.restoreCurrent({ ...witness, verifiedMetadataRevision: metadataRevision }, metadataRevision);
		return request.project;
	}

	async recoverPublication(
		request: Readonly<{
			project: SoundscaperProject;
			expectedMetadataRevision: number;
			expectedProject: Readonly<{
				projectRevision: number;
				projectSha256: string;
			}> | null;
		}>,
		projectEntryId: string,
		primary: unknown,
	): Promise<Readonly<SoundscaperDesktopBundleSnapshot> | null> {
		const projectId = String(request.project.id);
		try {
			const raw = await this.#bridge.readProjectBundle(projectId);
			if (raw !== null) {
				const snapshot = validateSoundscaperDesktopBundle(this.#profile, raw, projectId);
				if (snapshot.bundle.metadataRevision === request.expectedMetadataRevision + 1) {
					// Fresh publications own the entry allocated during admission, even when another document is identical.
					if (request.expectedProject === null && snapshot.bundle.project.id !== projectEntryId) return null;
					if (snapshot.bundle.project.id === projectEntryId && sameSoundscaperDesktopProject(snapshot.project, request.project)) return snapshot;
				}
				if (request.expectedProject
					&& snapshot.bundle.metadataRevision === request.expectedMetadataRevision
					&& snapshot.bundle.project.projectRevision === request.expectedProject.projectRevision
					&& snapshot.bundle.project.sha256 === request.expectedProject.projectSha256) {
					return null;
				}
				throw new Error('Publication recovery found a divergent project outcome.');
			}
			const catalog = validateSoundscaperDesktopCatalogSnapshot(await this.#bridge.listProjects());
			if (catalog.projects.some(({ id }) => id === projectId)) {
				throw new Error('Publication recovery found an unreadable catalog project.');
			}
			if (request.expectedProject === null
				&& catalog.metadataRevision === request.expectedMetadataRevision) return null;
			throw new Error('Publication recovery could not prove an unchanged main outcome.');
		} catch (recovery) {
			this.#ledger.clear();
			throw new SoundscaperDesktopProjectLibraryIndeterminateError(
				'publication', projectId, primary, recovery,
			);
		}
	}

	async deleteProject(projectIdValue: string): Promise<void> {
		const projectId = validateSoundscaperDesktopProjectId(projectIdValue);
		await this.observeCatalog();
		await this.#deleteByWitness(projectId, this.#ledger.takeCurrent(projectId));
	}

	async deleteAtCatalogRevision(projectId: string, metadataRevision: number, canDelete: () => boolean): Promise<TemporaryProjectPruneResult> {
		if (!await this.readProject(projectId, {}, metadataRevision)) return 'stale-catalog';
		const witness = this.#ledger.takeCurrent(projectId);
		if (witness.expectedMetadataRevision !== metadataRevision || witness.verifiedMetadataRevision !== metadataRevision) return 'stale-catalog';
		const result = await this.#deleteByWitness(projectId, witness, canDelete);
		if (result === 'skipped') this.#ledger.restoreCurrent(witness, metadataRevision);
		if (result === 'deleted') await this.#settleExactDelete(projectId);
		return result;
	}

	async #deleteByWitness(
		projectId: string, witness: SoundscaperDesktopCurrentWitness, canDelete?: () => boolean,
	): Promise<TemporaryProjectPruneResult> {
		if (canDelete?.() === false) return 'skipped';
		const intent = await this.#intents.create(witness);
		let authorized = false;
		try { authorized = canDelete?.() !== false; }
		finally { if (!authorized) await this.#intents.remove(intent); }
		if (!authorized) return 'skipped';
		let metadataRevision: number;
		try {
			const result = validateSoundscaperDesktopDeleteResult(await this.#bridge.deleteProject({
				projectId,
				expectedMetadataRevision: witness.expectedMetadataRevision,
				expectedProject: witness.expectedProject,
			}), projectId);
			if (result.metadataRevision !== witness.expectedMetadataRevision + 1) {
				throw new Error('The desktop delete acknowledgement changed its metadata revision.');
			}
			metadataRevision = result.metadataRevision;
		} catch (primary) {
			const recovered = await this.#recoverDelete(projectId, witness, primary);
			if (recovered.state === 'present') {
				await this.#intents.remove(intent);
				this.#ledger.clear();
				if (canDelete && recovered.metadataRevision > witness.expectedMetadataRevision) return 'stale-catalog';
				throw primary;
			}
			metadataRevision = recovered.metadataRevision;
		}
		this.#ledger.commitDelete(projectId, witness.expectedMetadataRevision, metadataRevision);
		this.#tombstones.set(projectId, intent);
		try { await this.cleanupDeletedProject(projectId); }
		catch (error) { throw new SoundscaperDesktopProjectLibraryCommittedError('delete', projectId, error); }
		return 'deleted';
	}

	async deleteProjectForRollback(projectId: string): Promise<true> {
		await this.deleteProject(projectId);
		await this.#settleExactDelete(projectId);
		return true;
	}

	async #settleExactDelete(projectId: string) {
		try {
			if (!await this.settleDeletedProject(projectId)) {
				throw new Error('The exact Scape rollback delete could not be settled.');
			}
		} catch (cause) {
			throw new SoundscaperDesktopProjectLibraryCommittedError('delete', projectId, cause);
		}
	}

	async cleanupDeletedProject(projectIdValue: string): Promise<boolean> {
		const projectId = validateSoundscaperDesktopProjectId(projectIdValue);
		if (!this.#tombstones.has(projectId)) return false;
		await this.#deleteShadow(projectId);
		return true;
	}

	async settleDeletedProject(projectIdValue: string): Promise<boolean> {
		const projectId = validateSoundscaperDesktopProjectId(projectIdValue);
		const intent = this.#tombstones.get(projectId);
		if (!intent) return false;
		if (await this.#store.loadProject(projectId) !== null) {
			throw new Error('The exact shadow remained after desktop delete reconciliation.');
		}
		await this.#intents.remove(intent);
		this.#tombstones.delete(projectId);
		return true;
	}

	async duplicateProject(
		sourceProjectIdValue: string,
		optionsValue: Readonly<SoundscaperDesktopDuplicateOptions>,
		admission: SoundscaperDesktopDuplicateAdmission,
	): Promise<SoundscaperProject> {
		const sourceProjectId = validateSoundscaperDesktopProjectId(sourceProjectIdValue);
		const options = validateSoundscaperDesktopDuplicateOptions(optionsValue);
		const assertCurrent = () => { admission.signal?.throwIfAborted(); admission.assertCurrent?.(); };
		assertCurrent();
		await this.observeCatalog(admission);
		assertCurrent();
		const witness = this.#ledger.takeCurrent(sourceProjectId);
		if (!sameSoundscaperDesktopProject(witness.project, admission.source)) {
			this.#ledger.restoreCurrent(witness, witness.expectedMetadataRevision);
			throw new Error('The desktop duplication source changed after it was inspected.');
		}
		const intended = createSoundscaperDesktopDuplicateProject(this.#profile, witness.project, options);
		const duplicateOperationId = createSoundscaperDesktopPublicationId();
		let snapshot: Readonly<SoundscaperDesktopBundleSnapshot>;
		try {
			snapshot = validateSoundscaperDesktopBundle(this.#profile, await this.#bridge.duplicateProject({
				sourceProjectId,
				copyProjectId: options.id,
				duplicateOperationId,
				title: options.title,
				timestamp: options.timestamp,
				expectedMetadataRevision: witness.expectedMetadataRevision,
				expectedSource: witness.expectedProject,
			}), options.id);
			if (snapshot.bundle.metadataRevision !== witness.expectedMetadataRevision + 1
				|| !sameSoundscaperDesktopProject(snapshot.project, intended)) {
				throw new Error('The committed desktop  duplicate changed its requested V21 publication.');
			}
		} catch (primary) {
			const recovered = await this.#recoverDuplicate(
				options.id, duplicateOperationId, intended, witness.expectedMetadataRevision, primary,
			);
			if (recovered === null) {
				this.#ledger.clear();
				throw primary;
			}
			snapshot = recovered;
		}
		try {
			const project = await this.#reconcile(snapshot);
			this.#ledger.commitSnapshot(witness.expectedMetadataRevision, snapshot);
			this.#ledger.restoreCurrent(witness, snapshot.bundle.metadataRevision);
			return project;
		} catch (error) {
			this.#ledger.clear();
			throw new SoundscaperDesktopProjectLibraryCommittedError('duplicate', options.id, error);
		}
	}

	async #recoverDelete(
		projectId: string,
		witness: SoundscaperDesktopCurrentWitness,
		primary: unknown,
	) {
		try {
			const raw = await this.#bridge.readProjectBundle(projectId);
			if (raw !== null) {
				const snapshot = validateSoundscaperDesktopBundle(this.#profile, raw, projectId);
				if (snapshot.bundle.project.id !== witness.entryId) {
					throw new Error('Delete recovery found a different native project entry.');
				}
				return { state: 'present', metadataRevision: snapshot.bundle.metadataRevision } as const;
			}
			const catalog = validateSoundscaperDesktopCatalogSnapshot(await this.#bridge.listProjects());
			if (catalog.projects.some(({ id }) => id === projectId)) {
				throw new Error('The deleted project remains in the catalog without a readable bundle.');
			}
			if (catalog.metadataRevision !== witness.expectedMetadataRevision + 1) {
				throw new Error('Delete recovery found an inexact catalog revision.');
			}
			return { state: 'deleted', metadataRevision: catalog.metadataRevision } as const;
		} catch (recovery) {
			this.#ledger.clear();
			throw new SoundscaperDesktopProjectLibraryIndeterminateError(
				'delete', projectId, primary, recovery,
			);
		}
	}

	async #recoverDuplicate(
		projectId: string,
		duplicateOperationId: string,
		intended: SoundscaperProject,
		expectedMetadataRevision: number,
		primary: unknown,
	) {
		try {
			const raw = await this.#bridge.readProjectBundle({ projectId, duplicateOperationId });
			if (raw !== null) {
				const snapshot = validateSoundscaperDesktopBundle(this.#profile, raw, projectId);
				if (snapshot.bundle.metadataRevision !== expectedMetadataRevision + 1
					|| !sameSoundscaperDesktopProject(snapshot.project, intended)) {
					throw new Error('The duplicate recovery destination contains another V21 project.');
				}
				return snapshot;
			}
			const catalog = validateSoundscaperDesktopCatalogSnapshot(await this.#bridge.listProjects());
			if (catalog.projects.some(({ id }) => id === projectId)) {
				throw new Error('The duplicate destination is catalogued without a readable bundle.');
			}
			return null;
		} catch (recovery) {
			this.#ledger.clear();
			throw new SoundscaperDesktopProjectLibraryIndeterminateError(
				'duplicate', projectId, primary, recovery,
			);
		}
	}

	async #deleteShadow(projectId: string) {
		const intent = this.#tombstones.get(projectId);
		if (!intent) throw new Error('The desktop  delete intent is unavailable.');
		const currentValue = await this.#store.loadProject(projectId);
		if (currentValue === null || currentValue === undefined) return;
		const current = snapshotSoundscaperDesktopProject(this.#profile, currentValue);
		if (Number(current.project.revision) !== intent.projectRevision
			|| current.sha256 !== intent.projectSha256
			|| !await this.#store.projectRepository.deleteExact(current.project)) {
			throw new Error('The V21 shadow changed before exact desktop delete cleanup.');
		}
	}
}
