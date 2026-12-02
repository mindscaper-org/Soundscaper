/* SPDX-License-Identifier: AGPL-3.0-only */
import { readSubprojectLinks, subprojectContentDigest } from '../../../../subprojects.ts';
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

const MAX_CACHED_FILES = 32;

/** Inspect saved documents on refresh and stage their media only while rendering them. */
export function createFileSubprojectReader(runtime: SubprojectFileRuntime) {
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
			if (documents.size >= MAX_CACHED_FILES) documents.delete(documents.keys().next().value!);
			documents.set(fileId, document);
			references.set(document.project, document);
		}
		return document.project.id === expectedId ? document.project : null;
	}

	function digest(project: SubprojectDocument, descendants: readonly string[]): string {
		const assetProof = references.get(project)?.assetProof;
		return subprojectContentDigest(project, assetProof === undefined ? descendants : [assetProof, ...descendants]);
	}

	async function withStagedGraph<Value>(root: ResolvedSubprojectNode, signal: AbortSignal | undefined,
		consume: (node: ResolvedSubprojectNode) => Promise<Value>): Promise<Value> {
		const staged = new Map<SubprojectDocument, SubprojectDocument>();
		const cleanups: (() => Promise<void>)[] = [];
		async function visit(node: ResolvedSubprojectNode): Promise<ResolvedSubprojectNode> {
			signal?.throwIfAborted();
			let project = staged.get(node.project);
			if (!project) {
				const entry = references.get(node.project);
				if (!entry) throw new Error('The inspected Scape project file is unavailable.');
				const opened = await runtime.read(entry.fileId, false, signal);
				if (opened?.close) cleanups.push(opened.close);
				if (!opened?.close || opened.version !== entry.version || opened.project.id !== node.project.id) {
					throw new DOMException('The Scape subproject changed while opening its media.', 'AbortError');
				}
				project = opened.project;
				staged.set(node.project, project);
			}
			const children: ResolvedSubprojectNode['children'][number][] = [];
			const links = readSubprojectLinks(project);
			for (const child of node.children) {
				// Staging rebinds source IDs when an active editor owns the same media.
				// Resolve each proxy in the rebound document before rendering descendants.
				const link = links.find(link => link.id === child.link.id);
				if (!link) throw new ReferenceError('The staged Scape subproject lost a nested link.');
				children.push({ link, node: child.node && child.node.digest !== link.contentDigest ? await visit(child.node) : null });
			}
			return { ...node, project, children };
		}
		try {
			return await consume(await visit(root));
		} finally {
			await Promise.allSettled(cleanups.reverse().map(close => close()));
		}
	}

	return Object.freeze({ load, digest, withStagedGraph, choose: runtime.choose,
		available: async (id: string) => Boolean(await runtime.version(id)) });
}
