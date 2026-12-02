/* SPDX-License-Identifier: AGPL-3.0-only */

import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const DESKTOP_BUNDLED_AMR_WASM = Object.freeze({
	file: 'src/common/editor/amr/amr.wasm',
	byteLength: 368_992,
	sha256: 'fddd1182ebd5c6eb21fc453d6bca44f189dec9979c340d0b92c8e1a4f76b2a78',
});

/** Copy only the exact reviewed AMR payload into the compiled desktop graph. */
export async function stageDesktopBundledAmrRuntime({ repositoryRoot, outputRoot }) {
	const source = join(repositoryRoot, DESKTOP_BUNDLED_AMR_WASM.file);
	const sourceMetadata = await lstat(source);
	if (!sourceMetadata.isFile() || sourceMetadata.isSymbolicLink()) {
		throw new Error('The reviewed desktop AMR payload must be a regular file.');
	}
	const payload = await readFile(source);
	const digest = createHash('sha256').update(payload).digest('hex');
	if (payload.byteLength !== DESKTOP_BUNDLED_AMR_WASM.byteLength
		|| digest !== DESKTOP_BUNDLED_AMR_WASM.sha256) {
		throw new Error('The reviewed desktop AMR payload does not match its exact evidence.');
	}
	const destination = join(outputRoot, DESKTOP_BUNDLED_AMR_WASM.file);
	await mkdir(dirname(destination), { recursive: true });
	await writeFile(destination, payload, { flag: 'wx', mode: 0o644 });
}
