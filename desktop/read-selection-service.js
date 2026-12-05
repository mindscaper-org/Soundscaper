/* SPDX-License-Identifier: AGPL-3.0-only */

import { extname } from 'node:path';

import {
	ACCEPTED_PROJECT_FILE_EXTENSIONS,
	READ_PROFILE_MATERIALIZED_V1,
	READ_PROFILE_SCAPE_RANGE_V1,
	READ_PROFILE_SELECTED_RANGE_V1,
	SCAPE_PROJECT_MIME_TYPE,
} from './constants.js';
import { acceptsFile, mimeTypeForPath } from './validation.js';

const PROJECT_EXTENSION_SET = new Set(ACCEPTED_PROJECT_FILE_EXTENSIONS);

// Native Scape projects use their archive reader; every other accepted file
// uses a selected range so opening it does not copy the original into memory.
export function readProfileForSelectedPath(purpose, filePath, wbPlusImportEnabled = false) {
	if ((purpose === 'project' || purpose === 'scape')
		&& PROJECT_EXTENSION_SET.has(extname(String(filePath || '')).toLowerCase())
		&& mimeTypeForPath(filePath) === SCAPE_PROJECT_MIME_TYPE) return READ_PROFILE_SCAPE_RANGE_V1;
	return acceptsFile(purpose, filePath, wbPlusImportEnabled) ? READ_PROFILE_SELECTED_RANGE_V1 : READ_PROFILE_MATERIALIZED_V1;
}

/** @param {{owner?: object, purpose?: string, originalFiles?: {registerRead(id: string, options: {owner: object}): unknown}, wbPlusImportEnabled?: boolean, sd2Files?: () => Promise<ReturnType<typeof import('./desktop-sd2-files.js').createDesktopSd2Files>>, assertCurrent?: () => void}} [options] */
export function registerSelectedReadCapability(store, filePath, options = {}) {
	const { owner, purpose, originalFiles, wbPlusImportEnabled = false, sd2Files, assertCurrent } = options;
	if (!store || typeof store !== 'object') throw new TypeError('A desktop read capability store is required');
	if (!acceptsFile(purpose, filePath, wbPlusImportEnabled)) throw new TypeError('The selected file type is not allowed');
	if (/\.sd2$/iu.test(filePath)) return registerSd2(store, filePath, owner, sd2Files, assertCurrent);
	const profile = readProfileForSelectedPath(purpose, filePath, wbPlusImportEnabled);
	const registered = profile === READ_PROFILE_SELECTED_RANGE_V1
		? store.registerSelectedRangePath(filePath, { owner }, wbPlusImportEnabled) : profile === READ_PROFILE_SCAPE_RANGE_V1
		? store.registerScapeRangePath(filePath, { owner })
		: store.registerMaterializedPath(filePath, { owner });
	return originalFiles ? Promise.resolve(registered).then(async (descriptor) => {
		const originalFile = await originalFiles.registerRead(descriptor.id, { owner });
		return originalFile ? Object.freeze({ ...descriptor, originalFile }) : descriptor;
	}) : registered;
}

async function registerSd2(store, path, owner, sd2Files, assertCurrent) {
	if (!sd2Files || !assertCurrent) throw new Error('The native Sound Designer II codec is unavailable.');
	const snapshot = await (await sd2Files()).import(path, assertCurrent);
	try {
		assertCurrent();
		return await store.registerOwnedSelectedRange(snapshot, { owner });
	} catch (error) {
		await snapshot.dispose();
		throw error;
	}
}

/** Fence a remembered project to the exact generation admitted by the registry. */
export async function registerRememberedScapeRead(store, file, { owner, originalFiles }) {
	const descriptor = await registerSelectedReadCapability(store, file.path, { owner, purpose: 'scape', originalFiles });
	let accepted = false;
	try {
		const grant = await store.resolveOriginalFileGrant(descriptor.id, { owner });
		accepted = grant?.path === file.path && Object.entries(file.identity).every(([key, value]) => grant.identity[key] === value);
		if (!accepted) throw new DOMException('The saved Scape file changed before it could be opened.', 'AbortError');
		return descriptor;
	} finally {
		if (!accepted) {
			try {
				if (descriptor.originalFile) originalFiles?.release(descriptor.originalFile.id, { owner });
			} finally { await store.release(descriptor.id, { owner }); }
		}
	}
}
