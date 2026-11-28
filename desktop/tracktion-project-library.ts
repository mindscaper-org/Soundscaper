/* SPDX-License-Identifier: AGPL-3.0-only */

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { dialog } from 'electron/main';

import { createDesktopSaveSizeWarningConfirmation } from './save-size-warning-dialog.ts';
import { createSoundscaperDesktopProjectLibraryHandshake } from './soundscaper-project-library-contract.ts';
import { registerSoundscaperDesktopProjectLibraryMainIpc, type SoundscaperDesktopProjectLibraryMainIpcRegistration } from './soundscaper-project-library-main-ipc.ts';
import { SoundscaperDesktopProjectLibraryMain } from './soundscaper-project-library-main.ts';
import { TemporaryProjectStorage } from './temporary-project-storage.ts';

interface TracktionProjectLibraryOptions {
	readonly configRoot: string;
	readonly appDataPath: string;
	readonly onLeaseLost: (error: unknown) => void;
}

export interface TracktionProjectLibrary {
	registerRenderer(options: {
		readonly handle: (channel: string, handler: (event: unknown, value?: unknown) => unknown) => void;
		readonly removeHandler: (channel: string) => void;
		readonly ownerFor: () => object;
	}): SoundscaperDesktopProjectLibraryMainIpcRegistration;
	close(): Promise<void>;
}

export async function openTracktionProjectLibrary(options: TracktionProjectLibraryOptions): Promise<TracktionProjectLibrary> {
	const storage = new TemporaryProjectStorage(join(options.configRoot, 'temporary-project-storage.json'), options.appDataPath, 'Soundscaper');
	const appDataPath = await storage.prepare((error) => console.error('Soundscaper could not move the project library.', error));
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, owner: { product: 'soundscaper', processId: process.pid, instanceId: randomUUID() },
		handshake: createSoundscaperDesktopProjectLibraryHandshake(), onLeaseLost: options.onLeaseLost,
		confirmFileSizeWarning: createDesktopSaveSizeWarningConfirmation((warning) => dialog.showMessageBox(warning)),
		testControl: null,
	});
	return {
		registerRenderer: (renderer) => registerSoundscaperDesktopProjectLibraryMainIpc({ ...renderer, main }),
		close: () => main.close(),
	};
}
