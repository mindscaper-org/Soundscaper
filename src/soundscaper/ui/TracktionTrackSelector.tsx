/* SPDX-License-Identifier: AGPL-3.0-only */

import { useLayoutEffect, useRef, type ReactNode } from 'react';

export function TracktionTrackSelector({ label, value, disabled, onSelect, children }: {
	readonly label: string;
	readonly value: string;
	readonly disabled: boolean;
	readonly onSelect: (trackId: string) => boolean;
	readonly children: ReactNode;
}) {
	const element = useRef<HTMLSelectElement | null>(null);
	const focusedSelection = useRef<HTMLSelectElement | null>(null);
	useLayoutEffect(() => {
		if (disabled) return;
		const control = focusedSelection.current;
		focusedSelection.current = null;
		if (control?.isConnected && control.ownerDocument.activeElement === control.ownerDocument.body) {
			control.focus({ preventScroll: true });
		}
	}, [disabled, value]);

	return <label>{label} <select ref={element} value={value} disabled={disabled} onChange={(event) => {
		const control = element.current;
		const focused = control && control.ownerDocument.activeElement === control ? control : null;
		if (onSelect(event.currentTarget.value)) focusedSelection.current = focused;
	}}>{children}</select></label>;
}
