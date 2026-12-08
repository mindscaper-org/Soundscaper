/* SPDX-License-Identifier: AGPL-3.0-only */
import { readSubprojectLinks, subprojectContentDigest, SUBPROJECT_LIMIT } from '../../../../subprojects.ts';
import type { SubprojectDocument } from '../../subproject-actions.ts';
import type { ResolvedSubprojectNode } from './subproject-graph.ts';

export interface SubprojectFileRuntime {
	choose(): Promise<{ fileId: string; project: SubprojectDocument } | null>;
	version(fileId: string): Promise<string | null>;
	read(fileId: string, metadataOnly: boolean, signal?: AbortSignal): Promise<{
		version: string;
		project: SubprojectDocument;
		close?: () => Promise<void>;
		assetProof?: string;
	} | null>;
}

interface InspectedFile {
	readonly fileId: string;
	readonly version: string;
	readonly project: SubprojectDocument;
	readonly assetProof?: string;
}

/** Inspect saved documents on refresh and stage their media only while rendering them. */
export function createFileSubprojectReader(runtime: SubprojectFileRuntime, reportCleanupFailure?: (error: unknown) => void) {
	const documents = new Map<string, InspectedFile>();
	const references = new WeakMap<SubprojectDocument, InspectedFile>();

	async function load(fileId: string, expectedId: string, signal?: AbortSignal): Promise<SubprojectDocument | null> {
		const version = await runtime.version(fileId);
		signal?.throwIfAborted();
		if (!version) {
			documents.delete(fileId);
			return null;
		}
		let document = documents.get(fileId);
		if (document?.version !== version) {
			const inspected = await runtime.read(fileId, true, signal);
			if (!inspected) return null;
			document = { ...inspected, fileId };
			documents.delete(fileId);
			if (documents.size >= SUBPROJECT_LIMIT) documents.delete(documents.keys().next().value!);
			documents.set(fileId, document);
			references.set(document.project, document);
		}
		return document.project.id === expectedId ? document.project : null;
	}

	function digest(project: SubprojectDocument, descendants: readonly string[], title?: string): string {
		const assetProof = references.get(project)?.assetProof;
		return subprojectContentDigest(project, assetProof === undefined ? descendants : [assetProof, ...descendants], title);
	}

	async function withStagedGraph<Value>(root: ResolvedSubprojectNode, signal: AbortSignal | undefined,
		consume: (node: ResolvedSubprojectNode) => Promise<Value>): Promise<Value> {
		const staged = new Map<ResolvedSubprojectNode, ResolvedSubprojectNode>();
		const cleanups: (() => Promise<void>)[] = [];
		async function visit(node: ResolvedSubprojectNode): Promise<ResolvedSubprojectNode> {
			signal?.throwIfAborted();
			const stagedNode = staged.get(node);
			if (stagedNode) return stagedNode;
			const project = await open(node);
			const links = new Map(readSubprojectLinks(project).map(link => [link.id, link]));
			const children: ResolvedSubprojectNode['children'][number][] = [];
			for (const child of node.children) {
				// Resolve each proxy in the rebound document before rendering descendants.
				const link = links.get(child.link.id);
				if (!link) throw new ReferenceError('The staged Scape subproject lost a nested link.');
				children.push({ link, node: child.node && child.node.digest !== link.contentDigest ? await visit(child.node) : null });
			}
			const rebound = { ...node, project, children };
			staged.set(node, rebound);
			return rebound;
		}
		const openedProjects = new Map<SubprojectDocument, SubprojectDocument>();
		async function open(node: ResolvedSubprojectNode) {
			let project = openedProjects.get(node.project);
			if (!project) {
				const entry = references.get(node.project);
				if (!entry) throw new Error('The inspected Scape project file is unavailable.');
				const opened = await runtime.read(entry.fileId, false, signal);
				if (opened?.close) cleanups.push(opened.close);
				if (!opened?.close || opened.version !== entry.version || opened.project.id !== node.project.id) {
					throw new DOMException('The Scape subproject changed while opening its media.', 'AbortError');
				}
				project = opened.project;
				openedProjects.set(node.project, project);
			}
			return project;
		}
		try {
			return await consume(await visit(root));
		} finally {
			const results = await Promise.allSettled(cleanups.reverse().map(async close => {
				try { await close(); } catch { await close(); }
			}));
			const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
			if (failures.length) reportCleanupFailure?.(new AggregateError(failures, 'Could not release staged subproject media.'));
		}
	}

	return Object.freeze({ load, digest, withStagedGraph, choose: runtime.choose,
		available: async (id: string) => Boolean(await runtime.version(id)) });
}
