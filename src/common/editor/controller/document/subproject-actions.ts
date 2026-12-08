/* SPDX-License-Identifier: AGPL-3.0-only */
import { createAddTrackCommand, createAddClipCommand } from '../../commands/factories.ts';
import type { AudioEditorCommand } from '../../commands/protocol.ts';
import { canAccessSubprojectLink, readSubprojectLinks, subprojectContentDigest, subprojectFileReference, subprojectFileScope, type SubprojectLink } from '../../subprojects.ts';
import { collectTakeGroupSourceIds } from '../../take-group-source-references.ts';
import { collectTrackPlaylistSourceIds } from '../../track-playlist-records.ts';
import { assertFollowingSubprojectsAvailable, assertSubprojectGraphAcyclic, cacheSubprojectDigests, cacheSubprojectDocumentReads, MissingSubprojectError, resolveSubprojectGraph, type ResolvedSubprojectNode } from './internal/subprojects/subproject-graph.ts';
import { createSubprojectRenderer, SubprojectRenderUnavailableError, type SubprojectRendererRuntime } from './internal/subprojects/subproject-renderer.ts';
import { createFileSubprojectReader, type SubprojectFileRuntime } from './internal/subprojects/subproject-files.ts';
import { EditorProjectChangedError, type EditorProjectToken } from '../shared/lifecycle.ts';

export function createStoredSubprojectActions(runtime: Omit<SubprojectRuntime, 'plan' | 'render'> & {
	readonly renderer: SubprojectRendererRuntime;
	readonly fileRuntime?: SubprojectFileRuntime;
}) {
	const renderer = createSubprojectRenderer(runtime.renderer);
	if (!runtime.fileRuntime) return createSubprojectActions({ ...runtime, ...renderer });
	const files = createFileSubprojectReader(runtime.fileRuntime, runtime.reportError);
	return createSubprojectActions({ ...runtime, ...renderer, files,
		render: (node, geometry, signal) => files.withStagedGraph(node, signal, staged => renderer.render(staged, geometry, signal)),
		retainUnavailableDescendants: undefined });
}

export interface SubprojectDocument extends Readonly<Record<string, unknown>> {
	readonly id: string;
	readonly title: string;
	readonly revision: number;
	readonly schemaFamily?: unknown;
	readonly schemaVersion: number;
	readonly sampleRate: number;
	readonly sources: readonly Readonly<Record<string, unknown>>[];
	readonly clips: readonly Readonly<Record<string, unknown>>[];
}
export interface SubprojectGeometry { readonly sampleRate: number; readonly channelCount: number; readonly frameCount: number }
export interface SubprojectRenderedSource {
	readonly source: Readonly<Record<string, unknown>>;
	/** Releases only unpublished bytes belonging to this operation. */
	discard(): Promise<void>;
}
export interface SubprojectRuntime {
	getProject(): SubprojectDocument | null;
	assertWritable(): void;
	captureGeneration?(): EditorProjectToken;
	assertGeneration?(token: EditorProjectToken): void;
	readonly files?: ReturnType<typeof createFileSubprojectReader>;
	loadProject(id: string): Promise<SubprojectDocument | null>;
	listProjects(): Promise<readonly { readonly id: string; readonly title?: unknown; readonly schemaFamily?: unknown; readonly updatedAt?: unknown }[]>;
	getLibraryId(): Promise<string>;
	commit(command: AudioEditorCommand): unknown;
	createId(prefix: string): string;
	openProject(id: string): Promise<unknown>;
	prepare(): Promise<unknown>;
	plan(project: SubprojectDocument, sampleRate: number): SubprojectGeometry;
	render(node: ResolvedSubprojectNode, geometry: SubprojectGeometry, signal?: AbortSignal): Promise<SubprojectRenderedSource>;
	retainUnavailableDescendants?(node: ResolvedSubprojectNode, signal?: AbortSignal): Promise<ResolvedSubprojectNode>;
	reportError(error: unknown): void;
	wait(signal: AbortSignal): Promise<void>;
}

/** Owns exact parent publication; rendering never obtains another project's write lock. */
export function createSubprojectActions(runtime: SubprojectRuntime) {
	let queue: Promise<unknown> = Promise.resolve();
	const installed = new Map<string, string>();
	const files = runtime.files;
	const desktopFiles = files !== undefined;
	const currentLibraryId = () => desktopFiles ? Promise.resolve('') : runtime.getLibraryId();
	const loadProject = (signal?: AbortSignal) => cacheSubprojectDocumentReads((id, fileId) =>
		files ? (fileId ? files.load(fileId, id, signal) : Promise.resolve(null)) : runtime.loadProject(id));
	const enqueue = <Result>(operation: () => Promise<Result>): Promise<Result> => {
		const next = queue.then(operation); queue = next.catch(() => undefined); return next;
	};
	function requireProject(): SubprojectDocument {
		runtime.assertWritable();
		const project = runtime.getProject();
		if (project?.schemaFamily !== 'soundscaper') throw new RangeError('Subprojects require an editable Soundscaper project.');
		return project;
	}
	function captureFence(signal?: AbortSignal) {
		const projectId = requireProject().id;
		const generation = runtime.captureGeneration?.();
		return (expected?: SubprojectDocument): SubprojectDocument => {
			signal?.throwIfAborted();
			if (generation) runtime.assertGeneration?.(generation);
			const current = requireProject();
			if (current.id !== projectId) throw new EditorProjectChangedError();
			if (expected && expected !== current) throw new DOMException('The parent project changed while rendering its subproject.', 'AbortError');
			return current;
		};
	}
	async function admitGraph(id: string, libraryId: string, parentId: string, signal?: AbortSignal, fileId?: string): Promise<ResolvedSubprojectNode> {
		const load = loadProject(signal);
		await assertSubprojectGraphAcyclic(id, libraryId, load, [parentId], signal, fileId, desktopFiles);
		return resolveSubprojectGraph(id, libraryId, load, [parentId], signal, files?.digest, fileId, desktopFiles);
	}
	async function publish(project: SubprojectDocument, expected: SubprojectLink | null,
		node: ResolvedSubprojectNode, geometry: SubprojectGeometry, libraryId: string, assertCurrent: ReturnType<typeof captureFence>,
		options: Readonly<{ signal?: AbortSignal; relink?: boolean; force?: boolean; observedDigest?: string; fileId?: string;
			reuseSource?: Readonly<Record<string, unknown>> }> = {}): Promise<Readonly<Record<string, unknown>>> {
		const { signal, relink, force, observedDigest = node.digest, fileId, reuseSource } = options;
		const rendered = reuseSource ? null : await runtime.render(node, geometry, signal);
		const source = reuseSource ?? rendered!.source;
		let committed = false;
		try {
			assertCurrent(project);
			const current = await admitGraph(node.project.id, libraryId, project.id, signal, fileId);
			assertCurrent(project);
			if (force) assertFollowingSubprojectsAvailable(current, libraryId, desktopFiles);
			if (current.digest !== observedDigest) throw new DOMException('The saved subproject changed before publication.', 'AbortError');
			const link: SubprojectLink = { ...geometry, id: expected?.id ?? runtime.createId('subproject'),
				projectId: node.project.id, libraryId: fileId ? subprojectFileScope(fileId) : libraryId, title: node.project.title.slice(0, 256),
				sourceId: String(source.id), revision: node.project.revision, contentDigest: node.digest,
				followLatest: expected?.followLatest ?? true };
			const install: AudioEditorCommand = relink && expected ? { type: 'subproject/relink', expected, link, source }
				: { type: 'subproject/install', expected, link, source };
			if (expected) runtime.commit(install);
			else {
				const trackId = runtime.createId('track');
				const selection = project.selection as { startFrame?: number } | undefined;
				runtime.commit({ type: 'batch', commands: [install,
					createAddTrackCommand({ id: trackId, type: 'audio', name: link.title }, project.sampleRate),
					createAddClipCommand(trackId, { id: runtime.createId('clip'), sourceId: link.sourceId,
						timelineStartFrame: selection?.startFrame ?? 0, sourceStartFrame: 0, durationFrames: geometry.frameCount }),
				] });
			}
			committed = true;
			installed.set(`${project.id}:${link.id}`, node.digest);
			return source;
		} finally { if (!committed) await rendered?.discard(); }
	}
	async function refresh(options: { readonly id?: string; readonly force?: boolean; readonly signal?: AbortSignal },
		assertCurrent: ReturnType<typeof captureFence>): Promise<void> {
		const original = assertCurrent(), libraryId = await currentLibraryId();
		assertCurrent(original);
		const proxySources = options.force ? null : currentSubprojectPlacementSources(original);
		const shared = new Map<string, Readonly<Record<string, unknown>>>();
		let load = loadProject(options.signal);
		let digestProject = cacheSubprojectDigests(files?.digest);
		for (const initial of readSubprojectLinks(original)) {
			if (options.id && initial.id !== options.id) continue;
			const project = assertCurrent();
			const link = readSubprojectLinks(project).find(candidate => candidate.id === initial.id);
			if (!link || (!link.followLatest && !options.force)) continue;
			if (proxySources && !proxySources.has(link.sourceId)) continue;
			if (!canAccessSubprojectLink(link, libraryId, desktopFiles)) {
				if (options.force) throw new RangeError('Relink this subproject to resume updates.');
				continue;
			}
			let node: ResolvedSubprojectNode;
			try {
				node = await resolveSubprojectGraph(link.projectId, libraryId, load, [project.id], options.signal, digestProject, subprojectFileReference(link), desktopFiles);
			} catch (error) {
				if (!options.force && error instanceof MissingSubprojectError) continue;
				throw error;
			}
			assertCurrent(project);
			if (options.force) assertFollowingSubprojectsAvailable(node, libraryId, desktopFiles);
			const alreadyPublished = (digest: string): boolean => digest === link.contentDigest
				|| installed.get(`${project.id}:${link.id}`) === digest;
			if (!options.force && alreadyPublished(node.digest)) continue;
			try {
				const observedDigest = node.digest;
				if (!options.force && node.children.length && runtime.retainUnavailableDescendants) {
					node = await runtime.retainUnavailableDescendants(node, options.signal);
					assertCurrent(project);
					if (alreadyPublished(node.digest)) continue;
				}
				const sourceKey = JSON.stringify([node.digest, link.sampleRate, link.channelCount, link.frameCount]);
				const copy = shared.get(sourceKey);
				const renamed = !options.force && link.title !== node.project.title.slice(0, 256)
					&& (files?.digest ?? subprojectContentDigest)(node.project,
						node.children.map(({ link, node }) => node?.digest ?? link.contentDigest), link.title) === link.contentDigest;
				const reuseSource = renamed ? project.sources.find(source => source.id === link.sourceId)
					: copy ? { ...copy, id: runtime.createId('subproject-source') } : undefined;
				const source = await publish(project, link, node, link, libraryId, assertCurrent,
					{ ...options, observedDigest, fileId: subprojectFileReference(link), reuseSource });
				shared.set(sourceKey, source);
			} catch (error) {
				if (options.force || !(error instanceof SubprojectRenderUnavailableError)) throw error;
				assertCurrent(project);
				continue;
			}
			load = loadProject(options.signal);
			digestProject = cacheSubprojectDigests(files?.digest);
		}
	}
	const actions = Object.freeze({
		libraryId: currentLibraryId,
		async candidates() {
			const assertCurrent = captureFence();
			const projects = desktopFiles ? [] : await runtime.listProjects();
			const id = assertCurrent().id;
			return projects.filter(project => project.id !== id && project.schemaFamily === 'soundscaper')
				.map(project => ({ id: project.id, title: String(project.title ?? project.id),
					updatedAt: typeof project.updatedAt === 'string' ? project.updatedAt : null }));
		},
		insertFile: async (): Promise<void> => {
			const assertCurrent = captureFence();
			const choice = await files?.choose();
			if (choice) { assertCurrent(); await actions.add(choice.project.id, choice.fileId); }
		},
		relinkFile: async (id: string): Promise<void> => {
			const assertCurrent = captureFence();
			const choice = await files?.choose();
			if (choice) { assertCurrent(); await actions.relink(id, choice.project.id, choice.fileId); }
		},
		fileAvailable: (id: string) => files?.available(id) ?? Promise.resolve(false),
		async add(projectId: string, fileId?: string) {
			const assertCurrent = captureFence();
			await enqueue(async () => {
				assertCurrent();
				await runtime.prepare();
				const project = assertCurrent();
				const libraryId = await currentLibraryId();
				const node = await admitGraph(projectId, libraryId, project.id, undefined, fileId);
				assertCurrent(project);
				await publish(project, null, node, runtime.plan(node.project, project.sampleRate), libraryId, assertCurrent, { fileId });
			});
		},
		async refresh(options: Parameters<typeof refresh>[0] = {}) {
			const assertCurrent = captureFence(options.signal);
			await enqueue(() => refresh(options, assertCurrent));
		},
		async relink(id: string, projectId: string, fileId?: string) {
			const assertCurrent = captureFence();
			await enqueue(async () => {
				const project = assertCurrent();
				const expected = readSubprojectLinks(project).find(link => link.id === id);
				if (!expected) throw new ReferenceError('Unknown subproject.');
				const libraryId = await currentLibraryId();
				const node = await admitGraph(projectId, libraryId, project.id, undefined, fileId);
				assertCurrent(project);
				await publish(project, expected, node, expected, libraryId, assertCurrent, { relink: true, fileId });
			});
		},
		async follow(id: string, followLatest: boolean): Promise<void> {
			const assertCurrent = captureFence();
			const project = assertCurrent();
			const link = readSubprojectLinks(project).find(candidate => candidate.id === id);
			if (!link) throw new ReferenceError('Unknown subproject.');
			if (followLatest) {
				const libraryId = await currentLibraryId();
				if (!canAccessSubprojectLink(link, libraryId, desktopFiles)) throw new RangeError('Relink this subproject before following changes.');
				await admitGraph(link.projectId, libraryId, project.id, undefined, subprojectFileReference(link));
				assertCurrent(project);
			}
			installed.delete(`${requireProject().id}:${id}`);
			runtime.commit({ type: 'subproject/follow', expected: link, followLatest });
		},
		detach(id: string): void {
			const link = readSubprojectLinks(requireProject()).find(candidate => candidate.id === id);
			if (!link) throw new ReferenceError('Unknown subproject.');
			runtime.commit({ type: 'subproject/detach', expected: link });
		},
		async open(id: string, openFile?: (fileId: string) => PromiseLike<unknown>): Promise<unknown> {
			const assertCurrent = captureFence();
			const project = assertCurrent();
			const link = readSubprojectLinks(project).find(candidate => candidate.id === id);
			if (!link) throw new ReferenceError('Unknown subproject.');
			if (!canAccessSubprojectLink(link, await currentLibraryId(), desktopFiles)) throw new RangeError('Relink this subproject before opening it.');
			assertCurrent(project);
			const fileId = subprojectFileReference(link);
			if (fileId) {
				if (!await files?.load(fileId, link.projectId)) throw new MissingSubprojectError();
				assertCurrent();
				if (!openFile) throw new TypeError('The Scape file opener is unavailable.');
				return await openFile(fileId);
			}
			return runtime.openProject(link.projectId);
		},
		async watch(signal: AbortSignal): Promise<void> {
			const projectId = requireProject().id;
			const assertCurrent = captureFence(signal);
			let lastError = '';
			while (!signal.aborted && runtime.getProject()?.id === projectId) {
				try { await enqueue(() => refresh({ signal }, assertCurrent)); lastError = ''; }
				catch (error) {
					if (signal.aborted || error instanceof EditorProjectChangedError) return;
					if (error instanceof DOMException && error.name === 'AbortError') { /* Retry the next saved generation. */ }
					else if (String(error) !== lastError) { lastError = String(error); runtime.reportError(error); }
				}
				try { await runtime.wait(signal); } catch { return; }
			}
		},
	});
	return actions;
}

function currentSubprojectPlacementSources(project: SubprojectDocument): ReadonlySet<string> {
	const ids = collectTrackPlaylistSourceIds(project, collectTakeGroupSourceIds(project));
	const bin = project.projectBin as { clips?: readonly Readonly<Record<string, unknown>>[] } | undefined;
	for (const clip of [...project.clips, ...bin?.clips ?? []]) {
		if (typeof clip.sourceId === 'string') ids.add(clip.sourceId);
	}
	return ids;
}

type SubprojectActions = ReturnType<typeof createSubprojectActions>;
export type SubprojectActionFacade = { readonly [Key in keyof SubprojectActions]:
	(...args: Parameters<SubprojectActions[Key]>) => Promise<Awaited<ReturnType<SubprojectActions[Key]>>>
};
