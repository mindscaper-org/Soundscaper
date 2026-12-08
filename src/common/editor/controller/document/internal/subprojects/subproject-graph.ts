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
const MAX_PROJECTS = 256;
const MAX_LINKS = 4096;
const MAX_CACHED_DOCUMENTS = 32;

export class MissingSubprojectError extends ReferenceError {
	constructor() { super('A linked subproject is missing.'); }
}

export function assertFollowingSubprojectsAvailable(node: ResolvedSubprojectNode, libraryId: string, desktopFiles = false): void {
	const checked = new Set<ResolvedSubprojectNode>();
	function visit(current: ResolvedSubprojectNode): void {
		if (checked.has(current)) return;
		checked.add(current);
		for (const { link, node: child } of current.children) {
			if (!link.followLatest || !canAccessSubprojectLink(link, libraryId, desktopFiles)) continue;
			if (!child) throw new MissingSubprojectError();
			visit(child);
		}
	}
	visit(node);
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
	await inspectSubprojectGraph(projectId, libraryId, load, ancestors, signal, () => '', fileId, desktopFiles, true);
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
	const root = await inspectSubprojectGraph(projectId, libraryId, load, ancestors, signal, digestProject, fileId, desktopFiles, false);
	if (!root) throw new MissingSubprojectError();
	return root;
}

interface InspectedBranch {
	readonly node: ResolvedSubprojectNode | null;
	readonly depth: number;
	readonly descendantIds: ReadonlySet<string>;
}

async function inspectSubprojectGraph(
	projectId: string, libraryId: string, load: LoadProject, ancestors: readonly string[], signal: AbortSignal | undefined,
	digestProject: DigestProject, fileId: string | undefined, desktopFiles: boolean, includePinned: boolean,
): Promise<ResolvedSubprojectNode | null> {
	const branches = new Map<string, InspectedBranch>();
	let projects = 0, links = 0;
	function cycle(): never { throw new RangeError('Subproject dependency cycle detected.'); }
	function tooDeep(): never { throw new RangeError('Subproject nesting exceeds the supported depth.'); }
	function tooLarge(): never { throw new RangeError('Subproject dependency graph exceeds its limit.'); }

	async function visit(id: string, path: readonly string[], reference?: string): Promise<InspectedBranch> {
		signal?.throwIfAborted();
		if (path.includes(id)) cycle();
		if (path.length >= SUBPROJECT_DEPTH_LIMIT) tooDeep();
		const key = reference ? JSON.stringify([id, reference]) : id;
		const cached = branches.get(key);
		if (cached) {
			if (path.some(parent => cached.descendantIds.has(parent))) cycle();
			if (path.length + cached.depth > SUBPROJECT_DEPTH_LIMIT) tooDeep();
			return cached;
		}
		if (++projects > MAX_PROJECTS) tooLarge();
		const project = await load(id, reference);
		signal?.throwIfAborted();
		if (!project) {
			const missing = { node: null, depth: 1, descendantIds: new Set<string>() };
			branches.set(key, missing);
			return missing;
		}
		if (project.id !== id) throw new ReferenceError('The saved source belongs to a different subproject.');
		if (project.schemaFamily !== 'soundscaper' || project.schemaVersion !== 1) throw new RangeError('Only current Soundscaper projects may be linked.');
		const children: ResolvedSubprojectNode['children'][number][] = [];
		const childLinks = readSubprojectLinks(project), childPath = [...path, id], descendantIds = new Set<string>();
		links += childLinks.length;
		if (links > MAX_LINKS) tooLarge();
		let depth = 1;
		for (const link of childLinks) {
			let node: ResolvedSubprojectNode | null = null;
			if (canAccessSubprojectLink(link, libraryId, desktopFiles)) {
				if (childPath.includes(link.projectId)) cycle();
				descendantIds.add(link.projectId);
				if (includePinned || link.followLatest) {
					const child = await visit(link.projectId, childPath, subprojectFileReference(link));
					node = child.node;
					depth = Math.max(depth, child.depth + 1);
					for (const id of child.descendantIds) descendantIds.add(id);
				}
			}
			children.push({ link, node });
		}
		const digest = digestProject(project, children.map(({ link, node }) => node?.digest ?? link.contentDigest));
		const branch = { node: { project, children, digest }, depth, descendantIds };
		branches.set(key, branch);
		return branch;
	}
	return (await visit(projectId, ancestors, fileId)).node;
}
