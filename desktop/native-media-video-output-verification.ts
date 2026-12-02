/* SPDX-License-Identifier: AGPL-3.0-only */

import { constants } from 'node:fs';
import { copyFile, lstat, mkdtemp, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { nativeLegacyVideoFormatForProfile } from '../src/common/editor/native-legacy-video-formats.ts';
import type { NativeMediaHostInvocation } from './native-media-helper-job.ts';

const PROFILES = new Set(['encode-webm-vp8', 'encode-webm-vp9', 'encode-webm-vp9-alpha', 'encode-webm-av1']);

/** Read back generated video bytes while keeping the destination directory write-only. */
export async function prepareNativeVideoOutputVerification(original: NativeMediaHostInvocation) {
	const output = original.temporaryOutputPath;
	const plan = original.plan;
	const candidate = output && plan && (original.operation === 'media-encode' || original.operation === 'media-render')
		? JSON.parse(String(await readFile(plan.path))) as { deliveryProfile?: unknown } : null;
	const profileId = candidate?.deliveryProfile;
	const legacy = nativeLegacyVideoFormatForProfile(profileId);
	const extension = typeof profileId === 'string' && PROFILES.has(profileId) ? 'webm' : legacy?.format.extension;
	const directory = output && extension ? await mkdtemp(join(dirname(output), '.framescaper-video-')) : null;
	const temporary = directory ? join(directory, `verified.${extension}`) : null;
	return {
		directory,
		invocation: temporary ? { ...original, destinationRoot: directory, temporaryOutputPath: temporary } : original,
		async publish(): Promise<void> {
			if (!temporary || !output) return;
			const metadata = await lstat(temporary);
			if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size < 1 || metadata.size > original.maximumOutputBytes) {
				throw new Error('The isolated encoder produced an invalid video output.');
			}
			await copyFile(temporary, output, constants.COPYFILE_EXCL);
		},
		async close(): Promise<void> {
			if (directory) await rm(directory, { recursive: true, force: true });
		},
	};
}
