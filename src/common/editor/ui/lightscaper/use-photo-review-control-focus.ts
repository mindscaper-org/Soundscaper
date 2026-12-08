/* SPDX-License-Identifier: AGPL-3.0-only */

import { useRef } from 'react';

/** Restore an initiating select after the browser drops focus when it becomes disabled. */
export function usePhotoReviewControlFocus(generation: unknown) {
	const pending = useRef<{ node: HTMLSelectElement; photoId: string; generation: unknown; waited: boolean } | null>(null);
	return {
		remember(node: HTMLSelectElement, photoId: string) {
			if (node.ownerDocument?.activeElement === node) pending.current = { node, photoId, generation, waited: false };
		},
		restore(locked: boolean, fallback: HTMLElement | null | undefined, rowAttribute: string) {
			const request = pending.current;
			if (!request) return;
			if (!Object.is(request.generation, generation)) { pending.current = null; return; }
			if (locked) { request.waited = true; return; }
			if (!request.waited) return;
			pending.current = null;
			const { node, photoId } = request, document = node.ownerDocument;
			if (document.activeElement !== document.body) return;
			if (node.isConnected && !node.disabled && node.closest(`[${rowAttribute}]`)?.getAttribute(rowAttribute) === photoId) node.focus();
			else fallback?.focus();
		},
	};
}
