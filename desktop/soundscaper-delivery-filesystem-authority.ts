/* SPDX-License-Identifier: AGPL-3.0-only */

import type {
	SoundscaperDeliveryFileIdentity,
	SoundscaperDeliveryFileInspection,
	SoundscaperDeliveryRoot,
} from './soundscaper-delivery-root.ts';

export type SoundscaperDeliveryFilesystemFence = (operation: string) => void;

const stageSnapshots = new WeakSet<Uint8Array>();

export function snapshotSoundscaperDeliveryChunk(value: unknown, offset: unknown, bytesWritten: number, declaredBytes: number): Uint8Array {
	return snapshotBytes(value, length => {
		if (length === 0 || length > 4 * 1024 * 1024) {
			throw new RangeError('A Soundscaper delivery chunk must be between 1 byte and 4 MiB.');
		}
		if (offset !== bytesWritten || length > declaredBytes - bytesWritten) {
			throw new RangeError('The Soundscaper delivery stream lost synchronization or exceeded its declaration.');
		}
	});
}

export function snapshotSoundscaperDeliveryPrefix(value: unknown, expectedLength: number, ready: boolean): Uint8Array {
	return snapshotBytes(value, length => {
		if (!expectedLength || length !== expectedLength || !ready) {
			throw new Error('The Soundscaper delivery final prefix is not admissible.');
		}
	});
}

/** Admit the byte range before detaching Main stage input for asynchronous filesystem writes. */
function snapshotBytes(value: unknown, admitLength: (byteLength: number) => void): Uint8Array {
	const source = value instanceof Uint8Array ? value
		: value instanceof ArrayBuffer ? new Uint8Array(value) : null;
	if (!source) throw new TypeError('Soundscaper delivery bytes must be binary data.');
	const length = source.byteLength;
	admitLength(length);
	const bytes = Uint8Array.from(source);
	if (bytes.byteLength !== length) admitLength(bytes.byteLength);
	stageSnapshots.add(bytes);
	return bytes;
}

export function isSoundscaperDeliveryFilesystemSnapshot(bytes: Uint8Array): boolean {
	return stageSnapshots.has(bytes);
}

export interface SoundscaperDeliveryFilesystemSession {
	readonly reference: string;
	readonly recoveryToken: string;
	readonly volumeIdentity: string;
	readonly fileIdentity: string;
	readonly settled: boolean;
	write(offset: number, bytes: Uint8Array): Promise<number>;
	patch(offset: number, bytes: Uint8Array): Promise<number>;
	seal(byteLength: number): Promise<SoundscaperDeliveryFileInspection>;
	inspect(): Promise<SoundscaperDeliveryFileInspection>;
	publish(finalName: string, journalId: string): Promise<SoundscaperDeliveryFileInspection>;
	abort(): Promise<'missing' | 'removed' | 'foreign'>;
	/** Drop this owner's live handles without removing successor-owned recovery state. */
	abandon(): Promise<void>;
}

export interface SoundscaperDeliveryFilesystemAuthority {
	open(value: Readonly<{
		root: SoundscaperDeliveryRoot;
		reference: string;
		finalName: string;
		maximumBytes: number;
		finalPrefixByteLength: 0 | 32;
		fence: SoundscaperDeliveryFilesystemFence;
	}>): Promise<SoundscaperDeliveryFilesystemSession>;
	removeRecovered(
		root: SoundscaperDeliveryRoot,
		recoveryToken: string,
		expected: SoundscaperDeliveryFileIdentity | SoundscaperDeliveryFileInspection,
		fence: SoundscaperDeliveryFilesystemFence,
	): Promise<'missing' | 'removed' | 'foreign'>;
	inspectFinal(
		root: SoundscaperDeliveryRoot,
		finalName: string,
		fence: SoundscaperDeliveryFilesystemFence,
	): Promise<SoundscaperDeliveryFileInspection | null>;
}

export class SoundscaperDeliveryFilesystemUnavailableError extends Error {
	readonly code = 'delivery-filesystem-unavailable';

	constructor(message = 'Authenticated persistent-delivery filesystem staging is unavailable.') {
		super(message);
		this.name = 'SoundscaperDeliveryFilesystemUnavailableError';
	}
}

/** Inspection confirmed an occupied final leaf with no admissible file identity. */
export class SoundscaperDeliveryForeignFinalError extends Error {}

/** Recovery failed to establish custody of the recorded stage. */
export class SoundscaperDeliveryStageOwnershipError extends Error {}

/** Complete preview/test authority that fails every filesystem operation with one typed reason. */
export function createUnavailableSoundscaperDeliveryFilesystemAuthority(
	detail: string,
): SoundscaperDeliveryFilesystemAuthority {
	const refuse = async (): Promise<never> => {
		throw new SoundscaperDeliveryFilesystemUnavailableError(detail);
	};
	return Object.freeze({
		open: refuse,
		removeRecovered: refuse,
		inspectFinal: refuse,
	});
}
