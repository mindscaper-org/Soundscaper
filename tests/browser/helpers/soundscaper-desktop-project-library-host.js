/* SPDX-License-Identifier: AGPL-3.0-only */

export function installDesktopProjectLibrary({ connectOnNextLoad = false, nativePluginStates = false } = {}) {
	if (connectOnNextLoad && !sessionStorage.getItem('__soundscaperDesktopProjectLibraryOnReload')) {
		sessionStorage.setItem('__soundscaperDesktopProjectLibraryOnReload', 'true');
		return;
	}
	const projects = new Map();
	const pending = new Map();
	const pluginBodies = new Map();
	const fences = new Map();
	const calls = [];
	let metadataRevision = 0;
	let rowNumber = 0;
	let fenceNumber = 0;
	const saved = sessionStorage.getItem('__soundscaperDesktopProjectLibraryFixture');
	if (saved) {
		const state = JSON.parse(saved);
		metadataRevision = state.metadataRevision;
		rowNumber = state.rowNumber;
		fenceNumber = state.fenceNumber;
		for (const [id, entry] of state.projects) projects.set(id, entry);
		for (const [id, entry] of state.pluginBodies ?? []) pluginBodies.set(id, entry);
	}
	const persist = () => sessionStorage.setItem('__soundscaperDesktopProjectLibraryFixture', JSON.stringify({
		metadataRevision, rowNumber, fenceNumber, projects: [...projects], pluginBodies: [...pluginBodies],
	}));
	const encoder = new TextEncoder();
	const handshake = Object.freeze({
		kind: 'soundscaper-project-library-handshake',
		version: 1,
		owner: 'soundscaper',
		schemaFamily: 'soundscaper',
		schemaVersion: 1,
		scapeFormatVersions: [1],
		attachedScapeFormatVersion: 1,
		storageDatabaseName: 'kw-media-soundscaper-editor-v1',
		desktopLibrarySchemaVersion: 1,
		desktopDatabaseUserVersion: 1,
		desktopLibraryScope: ['Soundscaper', 'project-library', 'v1'],
	});
	const digest = async (bytes) => Array.from(
		new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
		(byte) => byte.toString(16).padStart(2, '0'),
	).join('');
	const bundle = async (project, rowId) => {
		const document = JSON.stringify(project);
		const bytes = encoder.encode(document);
		const sha256 = await digest(bytes);
		return {
			metadataRevision,
			project: {
				id: rowId,
				projectId: project.id,
				name: project.title,
				metadataFile: `${rowId}/${project.revision}-${sha256}.json`,
				preferredProduct: 'soundscaper',
				updatedAtMs: Date.parse(project.updatedAt),
				schemaFamily: 'soundscaper',
				schemaVersion: 1,
				projectRevision: project.revision,
				byteLength: bytes.byteLength,
				sha256,
			},
			document,
			bodies: [],
		};
	};
	const listed = () => ({
		metadataRevision,
		projects: Array.from(projects.values(), ({ project }) => ({
			schemaFamily: 'soundscaper',
			schemaVersion: 1,
			id: project.id,
			title: project.title,
			revision: project.revision,
			updatedAt: project.updatedAt,
		})),
	});
	const sameWitness = async (entry, witness) => {
		if (entry === undefined) return witness === null;
		const current = await bundle(entry.project, entry.rowId);
		return witness?.projectRevision === entry.project.revision
			&& witness.projectSha256 === current.project.sha256;
	};
	const commit = async (project, rowId) => {
		metadataRevision += 1;
		projects.set(project.id, { project, rowId });
		persist();
		return bundle(project, rowId);
	};
	const bridge = Object.freeze({
		connect: async () => { calls.push('connect'); return handshake; },
		handshakeState: () => 'admitted',
		listProjects: async () => { calls.push('listProjects'); return listed(); },
		claimProjectWriteFence: async (id) => {
			calls.push('claimProjectWriteFence');
			const token = (++fenceNumber).toString(16).padStart(48, '0');
			fences.set(id, token);
			return token;
		},
		checkProjectWriteFence: async ({ projectId, writeFence }) => {
			calls.push('checkProjectWriteFence');
			return fences.get(projectId) === writeFence;
		},
		readProjectBundle: async (id) => {
			calls.push('readProjectBundle');
			const entry = projects.get(id);
			return entry === undefined ? null : bundle(entry.project, entry.rowId);
		},
		readBodyChunk: async () => { calls.push('readBodyChunk'); return new Uint8Array(); },
		beginPublication: async (request) => {
			calls.push('beginPublication');
			const entry = projects.get(request.project.id);
			if (request.expectedMetadataRevision !== metadataRevision
				|| !await sameWitness(entry, request.expectedProject)
				|| request.bodies.length !== 0) {
				throw new Error('Desktop publication lost its exact catalog witness.');
			}
			if (request.writeFence && fences.get(request.project.id) !== request.writeFence) {
				throw new Error('Desktop publication lost its write fence.');
			}
			pending.set(request.publicationId, structuredClone(request.project));
			return { publicationId: request.publicationId, maximumChunkBytes: 4 * 1024 * 1024, bodyCount: 0, requiredBodyIndexes: [] };
		},
		writePublicationChunk: async () => { throw new Error('Unexpected freeze body.'); },
		finishPublication: async ({ publicationId }) => {
			calls.push('finishPublication');
			const project = pending.get(publicationId);
			if (!project) throw new Error('Unknown desktop publication.');
			pending.delete(publicationId);
			const existing = projects.get(project.id);
			return commit(project, existing?.rowId ?? `fixture${++rowNumber}`);
		},
		abortPublication: async ({ publicationId }) => {
			calls.push('abortPublication');
			return pending.delete(publicationId);
		},
		deleteProject: async (request) => {
			calls.push('deleteProject');
			const entry = projects.get(request.projectId);
			if (request.expectedMetadataRevision !== metadataRevision
				|| !await sameWitness(entry, request.expectedProject)) {
				throw new Error('Desktop delete lost its exact catalog witness.');
			}
			projects.delete(request.projectId);
			metadataRevision += 1;
			persist();
			return { projectId: request.projectId, metadataRevision, deleted: true };
		},
		duplicateProject: async (request) => {
			calls.push('duplicateProject');
			const entry = projects.get(request.sourceProjectId);
			if (request.expectedMetadataRevision !== metadataRevision
				|| !await sameWitness(entry, request.expectedSource)
				|| projects.has(request.copyProjectId)) {
				throw new Error('Desktop duplicate lost its exact catalog witness.');
			}
			const copy = {
				...structuredClone(entry.project),
				id: request.copyProjectId,
				title: request.title,
				revision: 0,
				createdAt: request.timestamp,
				updatedAt: request.timestamp,
			};
			return commit(copy, `fixture${++rowNumber}`);
		},
		persistNativePluginState: async (bytes) => {
			if (!nativePluginStates) throw new Error('Unexpected plug-in state.');
			const sha256 = await digest(bytes);
			const descriptor = { kind: 'native-plugin-state', bodyId: `native-plugin-state:${sha256}`, byteLength: bytes.length, sha256 };
			pluginBodies.set(descriptor.bodyId, { ...descriptor, bytes: Array.from(bytes) });
			persist();
			return descriptor;
		},
		readNativePluginState: async (bodyId) => {
			const record = pluginBodies.get(bodyId);
			return record ? { ...record, bytes: Uint8Array.from(record.bytes) } : null;
		},
	});
	Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', {
		configurable: true,
		enumerable: true,
		value: Object.freeze({ v1: bridge }),
	});
	Object.defineProperty(globalThis, '__soundscaperDesktopProjectLibraryFixture', {
		configurable: true,
		value: Object.freeze({
			snapshot: () => ({
				projects: listed().projects.map(({ id, title, revision }) => ({ id, title, revision })),
				calls: [...calls],
			}),
		}),
	});
}
