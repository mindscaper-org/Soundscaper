/* SPDX-License-Identifier: AGPL-3.0-only */

import { useLayoutEffect, useRef, type RefObject } from 'react';

export function useTracktionEditRetryFocus(dialog: RefObject<HTMLDialogElement | null>, busy: boolean, failure: string) {
	const retryFocus = useRef<HTMLInputElement | null>(null);
	useLayoutEffect(() => {
		if (busy || !failure) return;
		const field = retryFocus.current;
		retryFocus.current = null;
		const modal = dialog.current;
		if (!field?.isConnected || !modal?.contains(field)) return;
		const { activeElement, body } = field.ownerDocument;
		if (activeElement === body || activeElement === modal) field.focus({ preventScroll: true });
	}, [busy, dialog, failure]);
	return () => { retryFocus.current = dialog.current?.querySelector<HTMLInputElement>('input:focus') ?? null; };
}
