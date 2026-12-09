/* SPDX-License-Identifier: AGPL-3.0-only */
import type { MotionPath } from './motion-property.ts';

/** Enclose the control hull of rendered segments. An open end's unused handle remains authored. */
export function motionPathControlBounds(path: MotionPath): readonly [left: number, top: number, right: number, bottom: number] {
	let left = Infinity; let top = Infinity; let right = -Infinity; let bottom = -Infinity;
	const include = (x: number, y: number) => {
		left = Math.min(left, x); top = Math.min(top, y);
		right = Math.max(right, x); bottom = Math.max(bottom, y);
	};
	for (let index = 0; index < path.vertices.length; index++) {
		const { point: [x, y], inTangent, outTangent } = path.vertices[index]!;
		include(x, y);
		if (path.closed || index > 0) include(x + inTangent[0], y + inTangent[1]);
		if (path.closed || index < path.vertices.length - 1) include(x + outTangent[0], y + outTangent[1]);
	}
	return [left, top, right, bottom];
}
