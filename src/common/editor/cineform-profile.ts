/* SPDX-License-Identifier: AGPL-3.0-only */

export function assertCineFormExportGeometry(canvas: Readonly<{ width: number; height: number }>): void {
	if (canvas.width % 16 !== 0 || canvas.height < 32) {
		throw new RangeError('CineForm export requires a width divisible by 16 and a height of at least 32 pixels.');
	}
}
