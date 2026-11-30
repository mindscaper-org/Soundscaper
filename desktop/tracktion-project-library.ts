/* SPDX-License-Identifier: AGPL-3.0-only */

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { createSoundscaperDesktopProjectLibraryHandshake } from './soundscaper-project-library-contract.ts';
import type { SoundscaperDesktopDocumentSizeConfirmation } from './soundscaper-project-library-document-size-warning.ts';
import { registerSoundscaperDesktopProjectLibraryMainIpc, type SoundscaperDesktopProjectLibraryMainIpcRegistration } from './soundscaper-project-library-main-ipc.ts';
import { SoundscaperDesktopProjectLibraryMain } from './soundscaper-project-library-main.ts';
import type { SoundscaperDesktopProjectLibraryTransferBundle } from './soundscaper-project-library-transfer-contract.ts';
import { TemporaryProjectStorage } from './temporary-project-storage.ts';
import type { SoundscaperDeliveryProjectAuthority } from './soundscaper-delivery-main-ipc.ts';

interface TracktionProjectLibraryOptions {
	readonly configRoot: string;
	readonly appDataPath: string;
	readonly onLeaseLost: (error: unknown) => void;
	readonly confirmFileSizeWarning: SoundscaperDesktopDocumentSizeConfirmation;
}

export interface TracktionProjectLibrary {
	readonly temporaryStorage: Pick<TemporaryProjectStorage, 'status' | 'select'>;
	registerRenderer(options: {
		readonly handle: (channel: string, handler: (event: unknown, value?: unknown) => unknown) => void;
		readonly removeHandler: (channel: string) => void;
		readonly ownerFor: () => object;
	}): SoundscaperDesktopProjectLibraryMainIpcRegistration;
	readCommittedProject(projectId: string): Promise<Readonly<SoundscaperDesktopProjectLibraryTransferBundle> | null>;
	readDeliveryAuthority(projectId: string): Promise<SoundscaperDeliveryProjectAuthority | null>;
	close(): Promise<void>;
}

export async function openTracktionProjectLibrary(options: TracktionProjectLibraryOptions): Promise<TracktionProjectLibrary> {
	const storage = new TemporaryProjectStorage(join(options.configRoot, 'temporary-project-storage.json'), options.appDataPath, 'Soundscaper');
	const appDataPath = await storage.prepare((error) => console.error('Soundscaper could not move the project library.', error));
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, owner: { product: 'soundscaper', processId: process.pid, instanceId: randomUUID() },
		handshake: createSoundscaperDesktopProjectLibraryHandshake(), onLeaseLost: options.onLeaseLost,
		confirmFileSizeWarning: options.confirmFileSizeWarning,
		testControl: null,
	});
	type ProjectRead = ReturnType<TracktionProjectLibrary['readCommittedProject']>;
	const projectReads = new Set<ProjectRead>();
	let closing: Promise<void> | undefined;
	async function readCommittedProject(projectId: string): ProjectRead {
		if (closing) return null;
		const reader = main.openSession(main.localHandshake);
		const read = reader.readProjectBundle(projectId).finally(() => reader.close());
		projectReads.add(read);
		try { return await read; }
		finally { projectReads.delete(read); }
	}
	return {
		temporaryStorage: storage,
		registerRenderer: (renderer) => registerSoundscaperDesktopProjectLibraryMainIpc({ ...renderer, main }),
		readCommittedProject,
		async readDeliveryAuthority(projectId) {
			const bundle = await readCommittedProject(projectId);
			if (!bundle) return null;
			const { projectId: id, projectRevision, sha256, name } = bundle.project;
			return { projectIdentity: { projectId: id, projectRevision, projectSha256: sha256 }, projectName: name };
		},
		close() {
			closing ??= Promise.allSettled(projectReads).then(() => main.close());
			return closing;
		},
	};
}
