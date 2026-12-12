/* SPDX-License-Identifier: AGPL-3.0-only */

import { FileSizeWarningRequiredError, type FileSizeWarning, type FileSizeWarningConfirmation, type FileSizeWarningOptions, type FileSizeWarningRequestOptions } from
	'../common/editor/controller/shared/file-size-warning.ts';
import { SCAPE_ARCHIVE_LIMITS } from '../common/scape/archive-limits.ts';

interface DesktopFreezeSizeOptions extends FileSizeWarningOptions {
	readonly assertCurrentEntry: (entryId: string) => void;
	readonly rememberForEntry: (entryId: string) => void;
}

/** Retain media-size consent only for one renderer owner and native project entry. */
export class SoundscaperDesktopFreezeSizeAdmission {
	readonly #accepted = new Map<string, Readonly<{ entryId: string; byteLength: number }>>();
	#confirmation?: FileSizeWarningConfirmation;
	#generation = 0;

	setConfirmation(confirmation?: FileSizeWarningConfirmation): void {
		if (confirmation !== undefined && typeof confirmation !== 'function') {
			throw new TypeError('Soundscaper desktop media confirmation must be a function.');
		}
		if (this.#confirmation !== confirmation) {
			this.#confirmation = confirmation;
			this.#accepted.clear();
			this.#generation += 1;
		}
	}

	forget(projectId: string): void { this.#accepted.delete(projectId); }

	options(projectId: string, nativeEntryId: string | undefined, options: FileSizeWarningOptions = {},
		usePresentation = false): DesktopFreezeSizeOptions {
		const threshold = SCAPE_ARCHIVE_LIMITS.maximumExpandedBytes;
		const captured = Object.freeze({ ...options });
		const generation = this.#generation;
		const confirm = captured.confirmFileSizeWarning ?? (usePresentation ? this.#confirmation : undefined);
		const previous = this.#accepted.get(projectId);
		let admitted = previous && previous.entryId === nativeEntryId && !captured.confirmFileSizeWarning
			? previous.byteLength : threshold;
		const assertCurrent = (): void => {
			assertSoundscaperDesktopMediaPublicationCurrent(captured);
			if (generation !== this.#generation) throw new Error('The desktop media confirmation owner changed.');
		};
		const assertCurrentEntry = (entryId: string): void => {
			assertCurrent();
			if (nativeEntryId !== undefined && nativeEntryId !== entryId) {
				throw new Error('The desktop media approval belongs to a different project entry.');
			}
		};
		const remember = (entryId: string): void => {
			if (admitted <= threshold) return;
			const current = this.#accepted.get(projectId);
			const byteLength = current?.entryId === entryId ? Math.max(current.byteLength, admitted) : admitted;
			this.#accepted.set(projectId, { entryId, byteLength });
		};
		return Object.freeze({ signal: captured.signal, assertCurrent, assertCurrentEntry,
			rememberForEntry(entryId: string) { assertCurrentEntry(entryId); remember(entryId); },
			confirmFileSizeWarning: async (warning: Readonly<FileSizeWarning>, request?: FileSizeWarningRequestOptions) => {
				assertCurrent(); request?.signal?.throwIfAborted();
				if (warning.label !== 'Desktop project media' || warning.thresholdBytes !== threshold
					|| !Number.isSafeInteger(warning.byteLength) || warning.byteLength < 0) {
					throw new TypeError('The desktop media approval cannot admit a different size policy.');
				}
				if (warning.byteLength <= admitted) return true;
				if (!confirm) throw new FileSizeWarningRequiredError(warning);
				const accepted = await confirm(warning, request);
				assertCurrent(); request?.signal?.throwIfAborted();
				if (accepted === true) {
					admitted = warning.byteLength;
					if (nativeEntryId !== undefined) remember(nativeEntryId);
				}
				return accepted;
			},
		});
	}
}

export function assertSoundscaperDesktopMediaPublicationCurrent(options: FileSizeWarningOptions): void {
	options.signal?.throwIfAborted();
	options.assertCurrent?.();
}
