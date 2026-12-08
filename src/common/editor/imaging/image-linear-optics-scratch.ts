/* SPDX-License-Identifier: AGPL-3.0-only */

export function linearDefringeRowScratchBytes(width: number): number {
	return width * 3 * 3 * Float64Array.BYTES_PER_ELEMENT;
}

export function linearVignetteRowScratchBytes(width: number): number {
	return Math.ceil(width / 2) * Float64Array.BYTES_PER_ELEMENT;
}
