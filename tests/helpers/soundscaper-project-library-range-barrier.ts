/* SPDX-License-Identifier: AGPL-3.0-only */

import filesystem, { open, type FileHandle } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import type { TestContext } from 'node:test';
import { deferred } from './async-test-control.ts';

/** Hold the shared authentication and one reader's range at their actual filesystem operations. */
export async function holdSoundscaperLibraryReads(context: TestContext, path: string, rangeLength: number, otherOffset: number) {
	const probe = await open(path, 'r');
	const prototype = Object.getPrototypeOf(probe) as {
		read(buffer: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesRead: number }>;
	};
	const read = prototype.read;
	await probe.close();

	const digest = { reached: deferred<void>(), release: deferred<void>() };
	const otherRange = { reached: deferred<void>(), release: deferred<void>() };
	const secondInspection = deferred<void>();
	const lstat = filesystem.lstat;
	let observingOther = false;
	const stat = context.mock.method(filesystem, 'lstat', async (name: Parameters<typeof lstat>[0]) => {
		const value = await lstat(name);
		if (observingOther && name === path) {
			observingOther = false;
			// The range reader must have a chance to join the shared digest after lstat returns.
			setImmediate(() => { secondInspection.resolve(); });
		}
		return value;
	});
	syncBuiltinESMExports();

	let verifications = 0;
	const reader = context.mock.method(prototype, 'read', async function (this: FileHandle,
		buffer: Uint8Array, offset: number, length: number, position: number,
	) {
		if (position === 0 && length > rangeLength
			&& new Error().stack?.includes('inspectSoundscaperDesktopProjectLibraryFile')) {
			verifications += 1;
			digest.reached.resolve();
			await digest.release.promise;
		}
		if (position === otherOffset && length === rangeLength) {
			otherRange.reached.resolve();
			await otherRange.release.promise;
		}
		return read.call(this, buffer, offset, length, position);
	});
	const release = () => { digest.release.resolve(); otherRange.release.resolve(); };
	context.signal.addEventListener('abort', release, { once: true });

	return {
		digest, otherRange, release,
		watchOtherInspection() { observingOther = true; return secondInspection.promise; },
		get verifications() { return verifications; },
		restore() {
			context.signal.removeEventListener('abort', release);
			reader.mock.restore();
			stat.mock.restore();
			syncBuiltinESMExports();
		},
	};
}
