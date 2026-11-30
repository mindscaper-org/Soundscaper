/* SPDX-License-Identifier: AGPL-3.0-only */

import { join } from 'node:path';
import { dialog } from 'electron/main';

import { IPC, MAX_READ_CAPABILITIES_PER_OWNER } from './constants.js';
import type { ReadCapabilityStore } from './file-capabilities.js';
import { registerFileSaveCapabilityIpc } from './main-file-capability-ipc.mjs';
import { OriginalFileOverwriteStore } from './original-file-overwrite.ts';
import { ProjectFileAssociations } from './project-file-associations.ts';
import { registerProjectSavingIpc } from './project-saving-main-ipc.ts';
import { cleanReadCapabilityDisplayName } from './read-capability-support.js';
import { registerRememberedScapeRead } from './read-selection-service.js';
import { createDesktopSaveSizeWarningConfirmation } from './save-size-warning-dialog.ts';
import { AtomicSaveManager, SaveTargetStore } from './save-targets.js';
import type { TemporaryProjectStorage } from './temporary-project-storage.ts';
import type { TracktionFileRenderer } from './tracktion-desktop-file-open.ts';
import { acceptsFile } from './validation.js';

export async function openTracktionProjectSaves(reads: ReadCapabilityStore, configRoot: string,
	projectDirectory = () => Promise.resolve<string | null>(null), storage?: Pick<TemporaryProjectStorage, 'status' | 'select'>) {
	const targets = new SaveTargetStore();
	const saves = new AtomicSaveManager({ targets, confirmFileSizeWarning: createDesktopSaveSizeWarningConfirmation((options) => dialog.showMessageBox(options)) });
	const originals = new OriginalFileOverwriteStore({ reads, targets, acceptsFile,
		cleanDisplayName: cleanReadCapabilityDisplayName, maximumCount: MAX_READ_CAPABILITIES_PER_OWNER });
	const files = new ProjectFileAssociations(join(configRoot, 'project-file-associations.json'), originals);
	try { await files.load(); }
	catch (error) { originals.dispose(); await saves.dispose(); throw error; }
	return {
		originals, files,
		registerRenderer({ handle, ownerFor, windowFor, editorOrigin }: TracktionFileRenderer): void {
			registerFileSaveCapabilityIpc({ channels: IPC, desktopSmokeProbe: { resolveSavePath: () => null },
				dialog, handle, opaqueId, ownerFor, readCapabilities: reads, saves, saveTargets: targets,
				originalFiles: originals, windowFor, projectDirectory });
			registerProjectSavingIpc({ channels: IPC, handle, ownerFor, files,
				scapeReads: {
					resolve: (id, owner) => reads.resolveOriginalFileGrant(id, { owner }),
					async register(file, owner, edit) {
						const descriptor = await registerRememberedScapeRead(reads, file, { owner, originalFiles: edit ? originals : undefined });
						return { ...descriptor, url: editorOrigin + new URL(descriptor.url).pathname };
					},
				},
				storage, async chooseFolder(defaultPath) {
					const result = await dialog.showOpenDialog(windowFor(), {
						title: 'Temporary data folder', defaultPath, properties: ['openDirectory', 'createDirectory'],
					});
					return result.canceled ? null : result.filePaths[0] ?? null;
				},
				prompt: (options) => dialog.showMessageBox(windowFor(), options) });
		},
		async revokeOwner(owner: object): Promise<void> {
			originals.revokeOwner(owner);
			await saves.revokeOwner(owner);
		},
		async dispose(): Promise<void> {
			originals.dispose();
			await saves.dispose();
		},
	};
}

function opaqueId(value: unknown, length: number): string {
	if (typeof value !== 'string' || value.length !== length || !/^[a-f0-9]+$/u.test(value)) {
		throw new TypeError('Invalid desktop file identifier.');
	}
	return value;
}
