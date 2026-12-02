/* SPDX-License-Identifier: AGPL-3.0-only */

import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const DESKTOP_BUNDLED_AC3_WASM = Object.freeze({
	file: 'src/common/editor/ac3/ac3.wasm',
	byteLength: 573_184,
	sha256: '0d6ec8008c0b59a09fa75226562713e707950ec60cda16bf78055ec0d5b8adb1',
});

/** Copy only the exact reviewed AC-3 payload into the compiled desktop graph. */
export async function stageDesktopBundledAc3Runtime({ repositoryRoot, outputRoot }) {
	const source = join(repositoryRoot, DESKTOP_BUNDLED_AC3_WASM.file);
	const sourceMetadata = await lstat(source);
	if (!sourceMetadata.isFile() || sourceMetadata.isSymbolicLink()) {
		throw new Error('The reviewed desktop AC-3 payload must be a regular file.');
	}
	const payload = await readFile(source);
	const digest = createHash('sha256').update(payload).digest('hex');
	if (payload.byteLength !== DESKTOP_BUNDLED_AC3_WASM.byteLength
		|| digest !== DESKTOP_BUNDLED_AC3_WASM.sha256) {
		throw new Error('The reviewed desktop AC-3 payload does not match its exact evidence.');
	}
	const destination = join(outputRoot, DESKTOP_BUNDLED_AC3_WASM.file);
	await mkdir(dirname(destination), { recursive: true });
	await writeFile(destination, payload, { flag: 'wx', mode: 0o644 });
}
