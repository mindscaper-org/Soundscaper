/* SPDX-License-Identifier: AGPL-3.0-only */

import type { SoundscaperDesktopProjectLibraryHandshake } from './soundscaper-project-library-contract.ts';
import type {
	SoundscaperDesktopProjectLibraryCatalogSnapshot,
	SoundscaperDesktopProjectLibraryDeleteResult,
} from './soundscaper-project-library-lifecycle-contract.ts';
import { validateSoundscaperDesktopProjectLibraryDeleteRequest } from './soundscaper-project-library-lifecycle-contract.ts';
import {
	readSoundscaperDesktopSessionBundle, type SoundscaperDesktopProjectLibraryLifecycleHost,
} from './soundscaper-project-library-lifecycle-host.ts';
import type { SoundscaperDesktopProjectLibraryPublicationHost } from './soundscaper-project-library-publication-host.ts';
import { admitSoundscaperDesktopProjectLibraryPublicationBodies } from './soundscaper-project-library-publication-files.ts';
import { DesktopProjectWriteFences } from './project-library-write-fence.ts';
import type { SoundscaperDesktopProjectLibraryLease } from './soundscaper-project-library-persistence-codecs.ts';
import type { SoundscaperDesktopConditionalPublication } from './soundscaper-project-library-write-fence.ts';
import {
	prepareSoundscaperDesktopProjectLibraryPublicationBeginRequest,
	prepareSoundscaperDesktopProjectLibraryPublicationChunkRequest,
	prepareSoundscaperDesktopProjectWriteFenceCheckRequest,
	validateSoundscaperDesktopProjectLibraryPublicationAdmission,
	validateSoundscaperDesktopProjectLibraryPublicationChunkAcknowledgement,
	validateSoundscaperDesktopProjectLibraryPublicationCompletionRequest,
	type SoundscaperDesktopAdmittedPublicationProject,
	type SoundscaperDesktopAdmittedPublicationChunk,
	type SoundscaperDesktopPublicationChunkSource,
	type SoundscaperDesktopProjectLibraryPublicationAdmission,
	type SoundscaperDesktopProjectLibraryPublicationBeginRequest,
	type SoundscaperDesktopProjectLibraryPublicationChunkAcknowledgement,
} from './soundscaper-project-library-publication-transport.ts';
import {
	MAXIMUM_SOUNDSCAPER_TRANSFER_CHUNK_BYTES,
	validateSoundscaperDesktopProjectLibraryProjectId,
	type SoundscaperDesktopProjectLibraryTransferBundle,
} from './soundscaper-project-library-transfer-contract.ts';
import {
	type SoundscaperDesktopProjectLibraryTransferService,
	type SoundscaperDesktopProjectLibraryTransferSession,
} from './soundscaper-project-library-transfer-service.ts';

const MAXIMUM_ACTIVE_SESSIONS = 16;
const REUSED_BODY_CHUNKS: AsyncIterable<Uint8Array> = {
	[Symbol.asyncIterator]() { throw new Error('Soundscaper desktop baseline reused body does not accept uploads'); },
};

export interface SoundscaperDesktopProjectLibraryMainSession {
	listProjects(): Promise<Readonly<SoundscaperDesktopProjectLibraryCatalogSnapshot>>;
	readProjectBundle(value: unknown): Promise<Readonly<SoundscaperDesktopProjectLibraryTransferBundle> | null>;
	readBodyChunk(value: unknown): Promise<Uint8Array>;
	claimProjectWriteFence(projectId: string): Promise<string>;
	checkProjectWriteFence(value: unknown): Promise<boolean>;
	beginPublication(value: unknown): Promise<Readonly<SoundscaperDesktopProjectLibraryPublicationAdmission>>;
	writePublicationChunk(
		value: unknown,
	): Promise<Readonly<SoundscaperDesktopProjectLibraryPublicationChunkAcknowledgement>>;
	finishPublication(value: unknown): Promise<Readonly<SoundscaperDesktopProjectLibraryTransferBundle>>;
	abortPublication(value: unknown): Promise<boolean>;
	deleteProject(value: unknown): Promise<Readonly<SoundscaperDesktopProjectLibraryDeleteResult>>;
	duplicateProject(value: unknown): Promise<Readonly<SoundscaperDesktopProjectLibraryTransferBundle>>;
	close(): Promise<void>;
}

/** Main-owned session authority. Renderer data can never provide its lease or owner. */
export class SoundscaperDesktopProjectLibraryMainSessionService {
	readonly localHandshake: Readonly<SoundscaperDesktopProjectLibraryHandshake>;
	readonly #host: SoundscaperDesktopProjectLibraryPublicationHost;
	readonly #lifecycle: SoundscaperDesktopProjectLibraryLifecycleHost;
	#lease: SoundscaperDesktopProjectLibraryLease;
	readonly #transfer: SoundscaperDesktopProjectLibraryTransferService;
	readonly #sessions = new Set<MainSession>();
	readonly #writeFences = new DesktopProjectWriteFences();
	#active: PublicationUpload | null = null;
	#lifecycleActive = false;
	#closed = false;
	#fenced: unknown = null;

	constructor(
		host: SoundscaperDesktopProjectLibraryPublicationHost,
		lifecycle: SoundscaperDesktopProjectLibraryLifecycleHost,
		lease: SoundscaperDesktopProjectLibraryLease,
		transfer: SoundscaperDesktopProjectLibraryTransferService,
	) {
		this.#host = host;
		this.#lifecycle = lifecycle;
		this.#lease = lease;
		this.#transfer = transfer;
		this.localHandshake = transfer.localHandshake;
		Object.freeze(this);
	}

	updateLease(lease: SoundscaperDesktopProjectLibraryLease): void {
		this.#lease = lease;
	}

	get activeSessions(): number {
		return this.#sessions.size;
	}

	get activePublication(): boolean {
		return this.#active !== null;
	}

	openSession(value: unknown): SoundscaperDesktopProjectLibraryMainSession {
		const transfer = this.#transfer.openSession(value);
		this.#assertAccepting();
		if (this.#sessions.size >= MAXIMUM_ACTIVE_SESSIONS) {
			throw new RangeError('Soundscaper desktop baseline main session capacity is exhausted');
		}
		const session = new MainSession(this, transfer);
		this.#sessions.add(session);
		return Object.freeze(session) as SoundscaperDesktopProjectLibraryMainSession;
	}

	async close(reason: unknown = new Error('Soundscaper desktop baseline main service is closed')): Promise<void> {
		if (this.#closed) return;
		this.#closed = true;
		await Promise.all([...this.#sessions].map((session) => session.closeFromService(reason)));
	}

	async fence(reason: unknown): Promise<void> {
		if (this.#fenced !== null) return;
		this.#fenced = reason;
		await Promise.all([...this.#sessions].map((session) => session.closeFromService(reason)));
	}

	async begin(session: MainSession, value: unknown) {
		this.#assertSession(session);
		const { request, fence, projectSnapshot } = prepareSoundscaperDesktopProjectLibraryPublicationBeginRequest(value);
		if (this.#active || this.#lifecycleActive) {
			throw new RangeError('Soundscaper desktop baseline publication capacity is exhausted');
		}
		const upload = new PublicationUpload(
			session,
			this.#host,
			this.#lease,
			request,
			projectSnapshot,
			fence ? { ...fence, fences: this.#writeFences } : undefined,
		);
		this.#active = upload;
		try {
			await upload.start();
			return validateSoundscaperDesktopProjectLibraryPublicationAdmission({
				publicationId: upload.id,
				maximumChunkBytes: MAXIMUM_SOUNDSCAPER_TRANSFER_CHUNK_BYTES,
				bodyCount: request.bodies.length,
				...upload.admission,
			}, request.bodies.length);
		} catch (error) {
			try { await upload.abort(error); }
			finally { if (this.#active === upload) this.#active = null; }
			throw error;
		}
	}

	claimProjectWriteFence(session: MainSession, projectIdValue: string): string {
		this.#assertSession(session);
		if (this.#lifecycleActive) throw new Error('Soundscaper desktop project lifecycle is busy');
		return this.#writeFences.claim(validateSoundscaperDesktopProjectLibraryProjectId(projectIdValue));
	}
	checkProjectWriteFence(session: MainSession, value: unknown): boolean {
		this.#assertSession(session);
		const { request, expectedDocument } = prepareSoundscaperDesktopProjectWriteFenceCheckRequest(value);
		return this.#host.fencedCurrent(request.projectId, { fences: this.#writeFences, token: request.writeFence, expectedDocument });
	}

	async write(session: MainSession, value: unknown) {
		this.#assertSession(session);
		const request = prepareSoundscaperDesktopProjectLibraryPublicationChunkRequest(value);
		const upload = this.#ownedUpload(session, request.publicationId);
		const result = await upload.write(request.bodyIndex, request.offset, request.bytes);
		return validateSoundscaperDesktopProjectLibraryPublicationChunkAcknowledgement(result, request);
	}

	async finish(session: MainSession, value: unknown) {
		this.#assertSession(session);
		const request = validateSoundscaperDesktopProjectLibraryPublicationCompletionRequest(value);
		const upload = this.#ownedUpload(session, request.publicationId);
		if (!upload.readyToFinish) return upload.finish();
		try { return await upload.finish(); }
		finally { if (this.#active === upload) this.#active = null; }
	}

	async abort(session: MainSession, value: unknown): Promise<boolean> {
		this.#assertSession(session);
		const request = validateSoundscaperDesktopProjectLibraryPublicationCompletionRequest(value);
		const upload = this.#active;
		if (!upload || upload.id !== request.publicationId || !upload.belongsTo(session)) return false;
		try {
			await upload.abort(new Error('Soundscaper desktop baseline renderer publication was aborted'));
			return true;
		} finally {
			if (this.#active === upload) this.#active = null;
		}
	}

	list(session: MainSession) {
		this.#assertSession(session);
		return Promise.resolve(this.#lifecycle.listProjects());
	}

	delete(session: MainSession, value: unknown, signal: AbortSignal) {
		this.#assertSession(session);
		const request = validateSoundscaperDesktopProjectLibraryDeleteRequest(value);
		this.#admitLifecycle();
		return Promise.resolve().then(() => {
			signal.throwIfAborted();
			return this.#lifecycle.deleteProject(request);
		}).then((result) => {
			this.#writeFences.revoke(request.projectId);
			return result;
		}).finally(() => {
			this.#lifecycleActive = false;
		});
	}

	duplicate(session: MainSession, value: unknown, signal: AbortSignal) {
		this.#assertSession(session);
		this.#admitLifecycle();
		return this.#lifecycle.duplicateProject(value, signal).finally(() => {
			this.#lifecycleActive = false;
		});
	}

	async detach(session: MainSession, reason: unknown, pending: ReadonlySet<Promise<unknown>>): Promise<void> {
		const active = this.#active;
		const upload = active?.belongsTo(session) ? active : null;
		try { await upload?.abort(reason); }
		finally {
			if (upload && this.#active === upload) this.#active = null;
			await Promise.allSettled(pending);
			this.#sessions.delete(session);
		}
	}

	#ownedUpload(session: MainSession, publicationId: string): PublicationUpload {
		const upload = this.#active;
		if (!upload || upload.id !== publicationId || !upload.belongsTo(session)) {
			throw new Error('Soundscaper desktop baseline publication does not belong to this main session');
		}
		return upload;
	}

	#admitLifecycle(): void {
		if (this.#active || this.#lifecycleActive) {
			throw new RangeError('Soundscaper desktop baseline publication capacity is exhausted');
		}
		this.#lifecycleActive = true;
	}

	#assertSession(session: MainSession): void {
		this.#assertAccepting();
		if (!this.#sessions.has(session)) throw new Error('Soundscaper desktop baseline main session is closed');
	}

	#assertAccepting(): void {
		if (this.#closed) throw new Error('Soundscaper desktop baseline main service is closed');
		if (this.#fenced !== null) {
			throw new Error('Soundscaper desktop baseline main service lost its writer fence', { cause: this.#fenced });
		}
	}
}

class MainSession implements SoundscaperDesktopProjectLibraryMainSession {
	readonly #controller = new AbortController();
	readonly #operations = new Set<Promise<unknown>>();
	readonly #service: SoundscaperDesktopProjectLibraryMainSessionService;
	readonly #transfer: SoundscaperDesktopProjectLibraryTransferSession;
	#closePromise: Promise<void> | null = null;
	#closed = false;

	constructor(
		service: SoundscaperDesktopProjectLibraryMainSessionService,
		transfer: SoundscaperDesktopProjectLibraryTransferSession,
	) {
		this.#service = service;
		this.#transfer = transfer;
	}

	readProjectBundle(value: unknown) {
		return this.#admit(() => readSoundscaperDesktopSessionBundle(value, this.#controller.signal, this.#transfer));
	}

	listProjects() {
		return this.#admit(() => this.#service.list(this));
	}

	readBodyChunk(value: unknown): Promise<Uint8Array> {
		return this.#admit(() => this.#transfer.readBodyChunk(value, this.#controller.signal));
	}

	claimProjectWriteFence(projectId: string): Promise<string> {
		return this.#admit(() => Promise.resolve(this.#service.claimProjectWriteFence(this, projectId)));
	}
	checkProjectWriteFence(value: unknown): Promise<boolean> {
		return this.#admit(() => Promise.resolve(this.#service.checkProjectWriteFence(this, value)));
	}

	beginPublication(value: unknown) {
		return this.#admit(() => this.#service.begin(this, value));
	}

	writePublicationChunk(value: unknown) {
		return this.#admit(() => this.#service.write(this, value));
	}

	finishPublication(value: unknown) {
		return this.#admit(() => this.#service.finish(this, value));
	}

	abortPublication(value: unknown) {
		return this.#admit(() => this.#service.abort(this, value));
	}

	deleteProject(value: unknown) {
		return this.#admit(() => this.#service.delete(this, value, this.#controller.signal));
	}

	duplicateProject(value: unknown) {
		return this.#admit(() => this.#service.duplicate(this, value, this.#controller.signal));
	}

	close(): Promise<void> {
		return this.closeFromService(new Error('Soundscaper desktop baseline main session is closed'));
	}

	closeFromService(reason: unknown): Promise<void> {
		if (this.#closePromise) return this.#closePromise;
		this.#closed = true;
		this.#closePromise = Promise.resolve().then(() => this.#service.detach(this, reason, this.#operations));
		this.#controller.abort(reason);
		return this.#closePromise;
	}

	#admit<Result>(operation: () => Promise<Result>): Promise<Result> {
		if (this.#closed) return Promise.reject(new Error('Soundscaper desktop baseline main session is closed'));
		let admitted: Promise<Result>;
		try { admitted = operation(); }
		catch (error) { return Promise.reject(error); }
		this.#operations.add(admitted);
		void admitted.then(
			() => { this.#operations.delete(admitted); },
			() => { this.#operations.delete(admitted); },
		);
		return admitted;
	}
}

class PublicationUpload {
	readonly #controller = new AbortController();
	readonly #staged = deferred<void>();
	readonly #finishRequested = deferred<void>();
	readonly id: string;
	readonly #host: SoundscaperDesktopProjectLibraryPublicationHost;
	readonly #lease: SoundscaperDesktopProjectLibraryLease;
	readonly #owner: MainSession;
	readonly #request: Readonly<SoundscaperDesktopProjectLibraryPublicationBeginRequest>;
	readonly #admittedProject: SoundscaperDesktopAdmittedPublicationProject;
	readonly #conditional: SoundscaperDesktopConditionalPublication | undefined;
	readonly #streams = new Map<number, PublicationByteStream>();
	#admitted = false;
	#projectEntryId = '';
	#requiredBodyIndexes: readonly number[] = [];
	#requiredPosition = 0;
	#offset = 0;
	#writePending = false;
	#starting: Promise<void> | null = null;
	#result: Promise<Readonly<SoundscaperDesktopProjectLibraryTransferBundle>> | null = null;

	constructor(
		owner: MainSession,
		host: SoundscaperDesktopProjectLibraryPublicationHost,
		lease: SoundscaperDesktopProjectLibraryLease,
		request: Readonly<SoundscaperDesktopProjectLibraryPublicationBeginRequest>,
		admittedProject: SoundscaperDesktopAdmittedPublicationProject,
		conditional: SoundscaperDesktopConditionalPublication | undefined,
	) {
		this.id = request.publicationId;
		this.#owner = owner;
		this.#host = host;
		this.#lease = lease;
		this.#request = request;
		this.#admittedProject = admittedProject;
		this.#conditional = conditional;
	}

	belongsTo(session: MainSession): boolean {
		return this.#owner === session;
	}
	get admission() {
		return { projectEntryId: this.#projectEntryId, requiredBodyIndexes: this.#requiredBodyIndexes };
	}

	get readyToFinish(): boolean {
		return this.#admitted && this.#requiredPosition === this.#requiredBodyIndexes.length && this.#offset === 0;
	}

	start(): Promise<void> {
		return this.#starting ??= this.#admit();
	}

	async #admit(): Promise<void> {
		const { requiredBodyIndexes, reusedBodies } = await admitSoundscaperDesktopProjectLibraryPublicationBodies(
			this.#host.paths, this.#request.bodies, this.#controller.signal);
		this.#controller.signal.throwIfAborted();
		this.#requiredBodyIndexes = requiredBodyIndexes;
		for (const index of this.#requiredBodyIndexes) this.#streams.set(index, new PublicationByteStream());
		const bodies = this.#request.bodies.map((descriptor, index) => ({
			descriptor, chunks: this.#streams.get(index) ?? REUSED_BODY_CHUNKS,
		}));
		this.#result = this.#host.publish({
			lease: this.#lease,
			expectedMetadataRevision: this.#request.expectedMetadataRevision,
			expectedProject: this.#request.expectedProject,
			project: this.#request.project,
			bodies,
		}, this.#controller.signal, this.#conditional, reusedBodies, {
			admittedProject: this.#admittedProject,
			onProjectEntryId: entryId => { this.#projectEntryId = entryId; },
			beforePrepare: () => {
				this.#staged.resolve();
				return this.#finishRequested.promise;
			},
		});
		void this.#result.catch((error: unknown) => {
			for (const stream of this.#streams.values()) stream.fail(error);
		});
		const first = this.#streams.get(this.#requiredBodyIndexes[0]!);
		await Promise.race([first?.waitUntilRead() ?? this.#staged.promise, this.#result.then(() => undefined)]);
		this.#controller.signal.throwIfAborted();
		this.#admitted = true;
	}

	async write(bodyIndex: number, offset: number, chunk: SoundscaperDesktopPublicationChunkSource) {
		if (!this.#admitted) throw new Error('Soundscaper desktop baseline publication has not been admitted');
		if (this.#writePending) throw new Error('Soundscaper desktop baseline publication chunk write is already pending');
		const nextIndex = this.#requiredBodyIndexes[this.#requiredPosition];
		const descriptor = nextIndex === undefined ? undefined : this.#request.bodies[nextIndex];
		if (!descriptor || bodyIndex !== nextIndex || offset !== this.#offset) {
			throw new Error('Soundscaper desktop baseline publication chunks must be sequential by body and offset');
		}
		if (chunk.byteLength > descriptor.byteLength - this.#offset) {
			throw new RangeError('Soundscaper desktop baseline publication chunk exceeds its declared body');
		}
		this.#writePending = true;
		const stream = this.#streams.get(bodyIndex)!;
		try {
			await stream.offer(chunk.capture());
			this.#offset += chunk.byteLength;
			const complete = this.#offset === descriptor.byteLength;
			const nextOffset = this.#offset;
			if (complete) {
				stream.complete();
				this.#requiredPosition += 1;
				this.#offset = 0;
			}
			return Object.freeze({ bodyIndex, nextOffset, complete });
		} finally {
			this.#writePending = false;
		}
	}

	async finish() {
		if (!this.#admitted) throw new Error('Soundscaper desktop baseline publication has not been admitted');
		if (!this.readyToFinish) {
			throw new Error('Soundscaper desktop baseline publication bodies are incomplete');
		}
		if (!this.#result) throw new Error('Soundscaper desktop baseline publication did not start');
		this.#finishRequested.resolve();
		return this.#result;
	}

	async abort(reason: unknown): Promise<void> {
		this.#controller.abort(reason);
		this.#finishRequested.resolve();
		for (const stream of this.#streams.values()) stream.fail(reason);
		await this.#starting?.catch(() => undefined);
		await this.#result?.catch(() => undefined);
	}
}

class PublicationByteStream implements AsyncIterableIterator<SoundscaperDesktopAdmittedPublicationChunk> {
	readonly #ready = deferred<void>();
	#complete = false;
	#failure: unknown = null;
	#pending: { chunk: SoundscaperDesktopAdmittedPublicationChunk; consumed: ReturnType<typeof deferred<void>> } | null = null;
	#waiting: ReturnType<typeof deferred<void>> | null = null;
	#read = false;

	[Symbol.asyncIterator](): this {
		return this;
	}

	waitUntilRead(): Promise<void> {
		return this.#ready.promise;
	}

	async next(): Promise<IteratorResult<SoundscaperDesktopAdmittedPublicationChunk>> {
		if (!this.#read) { this.#read = true; this.#ready.resolve(); }
		while (!this.#pending) {
			if (this.#failure !== null) throw this.#failure;
			if (this.#complete) return { done: true, value: undefined };
			this.#waiting = deferred<void>();
			await this.#waiting.promise;
			this.#waiting = null;
		}
		const pending = this.#pending;
		this.#pending = null;
		pending.consumed.resolve();
		return { done: false, value: pending.chunk };
	}

	offer(chunk: SoundscaperDesktopAdmittedPublicationChunk): Promise<void> {
		if (this.#failure !== null) return Promise.reject(this.#failure);
		if (this.#complete) return Promise.reject(new Error('Soundscaper desktop baseline publication body is complete'));
		if (this.#pending) return Promise.reject(new Error('Soundscaper desktop baseline publication stream capacity is exhausted'));
		const consumed = deferred<void>();
		this.#pending = { chunk, consumed };
		this.#wake();
		return consumed.promise;
	}

	complete(): void {
		this.#complete = true;
		this.#wake();
	}

	fail(reason: unknown): void {
		if (this.#failure !== null || this.#complete) return;
		this.#failure = reason;
		this.#pending?.consumed.reject(reason);
		this.#pending = null;
		this.#wake();
	}

	#wake(): void {
		this.#waiting?.resolve();
	}
}

function deferred<Value>() {
	let resolve!: (value: Value | PromiseLike<Value>) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<Value>((resolvePromise, rejectPromise) => {
		resolve = resolvePromise;
		reject = rejectPromise;
	});
	return { promise, resolve, reject };
}
