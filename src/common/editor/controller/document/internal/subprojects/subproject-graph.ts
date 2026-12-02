/* SPDX-License-Identifier: AGPL-3.0-only */
import { canAccessSubprojectLink, readSubprojectLinks, subprojectContentDigest, subprojectFileReference, SUBPROJECT_DEPTH_LIMIT, type SubprojectLink } from '../../../../subprojects.ts';
import type { SubprojectDocument } from '../../subproject-actions.ts';

export interface ResolvedSubprojectNode {
	readonly project: SubprojectDocument;
	readonly digest: string;
	readonly children: readonly { readonly link: SubprojectLink; readonly node: ResolvedSubprojectNode | null }[];
}

type LoadProject = (id: string, fileId?: string) => Promise<SubprojectDocument | null>;
type DigestProject = (project: SubprojectDocument, descendants: readonly string[]) => string;
const MAX_VISITED_NODES = 256;
const MAX_CACHED_DOCUMENTS = 32;

export class MissingSubprojectError extends ReferenceError {
	constructor() { super('A linked subproject is missing.'); }
}

export function assertFollowingSubprojectsAvailable(node: ResolvedSubprojectNode, libraryId: string, desktopFiles = false): void {
	for (const { link, node: child } of node.children) {
		if (!link.followLatest || !canAccessSubprojectLink(link, libraryId, desktopFiles)) continue;
		if (!child) throw new MissingSubprojectError();
		assertFollowingSubprojectsAvailable(child, libraryId, desktopFiles);
	}
}

/** Share committed reads within one inspection. Publication starts a fresh inspection. */
export function cacheSubprojectDocumentReads(load: LoadProject): LoadProject {
	const reads = new Map<string, ReturnType<LoadProject>>();
	return (id, fileId) => {
		const key = fileId ? JSON.stringify([id, fileId]) : id;
		const cached = reads.get(key);
		if (cached) return cached;
		const pending = load(id, fileId);
		if (reads.size < MAX_CACHED_DOCUMENTS) reads.set(key, pending);
		return pending;
	};
}

/** A refresh reads detached saved documents and retains only their last descendant signature. */
export function cacheSubprojectDigests(digestProject: DigestProject = subprojectContentDigest): DigestProject {
	const signatures = new WeakMap<SubprojectDocument, { readonly descendants: readonly string[]; readonly digest: string }>();
	return (project, descendants) => {
		const previous = signatures.get(project);
		if (previous?.descendants.length === descendants.length
			&& descendants.every((digest, index) => digest === previous.descendants[index])) return previous.digest;
		const digest = digestProject(project, descendants);
		signatures.set(project, { descendants, digest });
		return digest;
	};
}

/** Pinned links also participate in cycle admission, even though they do not refresh. */
export async function assertSubprojectGraphAcyclic(projectId: string, libraryId: string,
	load: LoadProject, ancestors: readonly string[], signal?: AbortSignal, fileId?: string, desktopFiles = false): Promise<void> {
	let count = 0;
	async function visit(id: string, path: readonly string[], reference?: string): Promise<void> {
		signal?.throwIfAborted();
		if (path.includes(id)) throw new RangeError('Subproject dependency cycle detected.');
		if (path.length >= SUBPROJECT_DEPTH_LIMIT || ++count > MAX_VISITED_NODES) throw new RangeError('Subproject dependency depth or size exceeds its limit.');
		const project = await load(id, reference);
		if (!project) return;
		for (const link of readSubprojectLinks(project)) if (canAccessSubprojectLink(link, libraryId, desktopFiles)) await visit(link.projectId, [...path, id], subprojectFileReference(link));
	}
	await visit(projectId, ancestors, fileId);
}

/** Read only committed documents. Pinned or foreign links consume their installed PCM. */
export async function resolveSubprojectGraph(
	projectId: string,
	libraryId: string,
	load: LoadProject,
	ancestors: readonly string[] = [],
	signal?: AbortSignal,
	digestProject: DigestProject = subprojectContentDigest,
	fileId?: string,
	desktopFiles = false,
): Promise<ResolvedSubprojectNode> {
	let count = 0;
	async function visit(id: string, path: readonly string[], reference?: string): Promise<ResolvedSubprojectNode | null> {
		signal?.throwIfAborted();
		if (path.includes(id)) throw new RangeError('Subproject dependency cycle detected.');
		if (path.length >= SUBPROJECT_DEPTH_LIMIT) throw new RangeError('Subproject nesting exceeds the supported depth.');
		if (++count > MAX_VISITED_NODES) throw new RangeError('Subproject dependency graph exceeds its limit.');
		const project = await load(id, reference);
		signal?.throwIfAborted();
		if (!project) return null;
		if (project.id !== id) throw new ReferenceError('The saved source belongs to a different subproject.');
		if (project.schemaFamily !== 'soundscaper' || project.schemaVersion !== 1) throw new RangeError('Only current Soundscaper projects may be linked.');
		const children: ResolvedSubprojectNode['children'][number][] = [];
		for (const link of readSubprojectLinks(project)) {
			if (canAccessSubprojectLink(link, libraryId, desktopFiles) && [...path, id].includes(link.projectId)) throw new RangeError('Subproject dependency cycle detected.');
			const node = link.followLatest && canAccessSubprojectLink(link, libraryId, desktopFiles) ? await visit(link.projectId, [...path, id], subprojectFileReference(link)) : null;
			children.push({ link, node });
		}
		return { project, children, digest: digestProject(project, children.map(({ link, node }) => node?.digest ?? link.contentDigest)) };
	}
	const root = await visit(projectId, ancestors, fileId);
	if (!root) throw new MissingSubprojectError();
	return root;
}
