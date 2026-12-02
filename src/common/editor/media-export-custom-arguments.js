/* SPDX-License-Identifier: AGPL-3.0-only */

const MAX_CUSTOM_ARGUMENTS = 64;
const MAX_CUSTOM_ARGUMENT_LENGTH = 256;

export function normalizeCustomFfmpegArguments(value) {
	if (!Array.isArray(value)) throw new TypeError('Custom FFmpeg arguments must be an array.');
	if (value.length > MAX_CUSTOM_ARGUMENTS) throw new RangeError(`Custom FFmpeg export supports at most ${MAX_CUSTOM_ARGUMENTS} arguments.`);
	const forbidden = new Set(['-i', '-y', '-n', '-progress', '-report']);
	return Object.freeze(value.map((item, index) => {
		const argument = String(item);
		if (!argument || argument.length > MAX_CUSTOM_ARGUMENT_LENGTH || argument.includes('\0') || argument.includes('\r') || argument.includes('\n')) {
			throw new RangeError(`Custom FFmpeg argument ${index} is invalid.`);
		}
		if (forbidden.has(argument) || /^(?:https?|ftp|file|concat|crypto|data):/i.test(argument)) {
			throw new RangeError(`Custom FFmpeg argument ${argument} is not allowed.`);
		}
		return argument;
	}));
}
