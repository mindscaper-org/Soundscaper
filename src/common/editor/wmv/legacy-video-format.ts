/* SPDX-License-Identifier: AGPL-3.0-only */

export const LEGACY_VIDEO_INPUT_LIMIT = 32 * 1024 * 1024;
export const LEGACY_VIDEO_OUTPUT_LIMIT = 256 * 1024 * 1024;
export const LEGACY_VIDEO_EDITING_MIME = 'video/webm';

export const LEGACY_VIDEO_EXTENSIONS = Object.freeze([
	'3g2', '3gp', 'asf', 'avi', 'dif', 'divx', 'dv', 'f4v', 'flv', 'h261', 'h262', 'h263', 'm1v', 'm2p', 'm2v', 'm4v',
	'mj2', 'mjp2', 'mjpeg', 'mjpg', 'mkv', 'mov', 'mp4', 'mpeg', 'mpg', 'mpv', 'mxf', 'qt', 'rm', 'rmvb', 'rv', 'vob', 'wmv', 'xvid',
]);

export function legacyVideoEditingName(name: string): string {
	const extension = name.lastIndexOf('.');
	return `${extension > 0 ? name.slice(0, extension) : name}.webm`;
}
