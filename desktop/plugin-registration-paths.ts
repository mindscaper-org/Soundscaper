/* SPDX-License-Identifier: AGPL-3.0-only */
import { lstatSync, realpathSync, statSync, type BigIntStats } from 'node:fs';
import { createHash } from 'node:crypto';
import { nativeChildFileIdentityFromStat, portableNativeChildFileIdentity } from './native-child-file-identity.ts';

/**
 * The main-private location one scan runs against. The digest names the
 * root-and-format pair the durable quarantine is keyed by, and the identity is
 * captured here so the grant names the directory main resolved rather than
 * whatever the path happens to point at by the time the helper opens it.
 */
export function scanRootLocation(root: Readonly<{ path: string; format: string }>) {
	const path = process.platform === 'win32' ? withWindowsDirectoryCasing(root.path) : root.path;
	const identity = fileIdentity(path, (entry) => entry.isDirectory());
	if (!identity) return null;
	return Object.freeze({
		path,
		identity,
		scanDigest: createHash('sha256').update(`${root.format}\u0000${root.path}`).digest('hex'),
	});
}

function withWindowsDirectoryCasing(path: string): string {
	try {
		if (!lstatSync(path).isDirectory()) return path;
		const canonical = realpathSync.native(path);
		if (canonical.toLowerCase() === path.toLowerCase()) return canonical;
	} catch { /* Missing roots and redirected paths retain the normal scan admission checks. */ }
	return path;
}

function fileIdentity(path: string, admits: (entry: BigIntStats) => boolean = (entry) => entry.isFile()) {
	let entry;
	try {
		entry = statSync(path, { bigint: true });
	} catch {
		return null;
	}
	if (!admits(entry)) return null;
	return portableNativeChildFileIdentity(nativeChildFileIdentityFromStat(entry));
}

export function pluginCandidateIdentity(path: string) {
	return fileIdentity(path, (entry) => entry.isFile() || entry.isDirectory());
}
