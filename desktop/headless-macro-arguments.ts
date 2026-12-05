/* SPDX-License-Identifier: AGPL-3.0-only */

import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { resolve } from 'node:path';

const MAX_SOURCE_BYTES = 256 * 1024;
const MAX_INPUTS = 100;

export const HEADLESS_MACRO_USAGE = 'Usage: soundscaper run SCRIPT --input AUDIO [--input AUDIO ...] --out-dir DIR [--format wav|flac|mp3]';

export interface HeadlessMacroArguments {
	readonly kind: 'run';
	readonly script: string;
	readonly inputs: readonly string[];
	readonly outputDirectory: string;
	readonly format: 'wav' | 'flac' | 'mp3';
}

export function parseHeadlessMacroArguments(argv: readonly string[], cwd: string): HeadlessMacroArguments | { kind: 'help' } | null {
	if (argv[0] !== 'run') return null;
	if (argv.length === 2 && ['--help', '-h'].includes(argv[1] ?? '')) return { kind: 'help' };
	const script = resolve(cwd, requiredValue(argv[1], 'A script path'));
	const inputs: string[] = [];
	let outputDirectory: string | undefined;
	let format: HeadlessMacroArguments['format'] | undefined;
	for (let index = 2; index < argv.length; index += 2) {
		const option = argv[index];
		switch (option) {
			case '--input':
				inputs.push(resolve(cwd, requiredValue(argv[index + 1], option)));
				if (inputs.length > MAX_INPUTS) throw new RangeError(`Specify at most ${MAX_INPUTS} input files.`);
				break;
			case '--out-dir':
				if (outputDirectory !== undefined) throw new TypeError('--out-dir may only be specified once.');
				outputDirectory = resolve(cwd, requiredValue(argv[index + 1], option));
				break;
			case '--format': {
				if (format !== undefined) throw new TypeError('--format may only be specified once.');
				const value = requiredValue(argv[index + 1], option);
				if (value !== 'wav' && value !== 'flac' && value !== 'mp3') throw new TypeError('--format requires wav, flac or mp3.');
				format = value;
				break;
			}
			default: throw new TypeError(`Unknown option ${JSON.stringify(option)}.`);
		}
	}
	if (!inputs.length) throw new TypeError('At least one --input is required.');
	if (outputDirectory === undefined) throw new TypeError('--out-dir is required.');
	return { kind: 'run', script, inputs, outputDirectory, format: format ?? 'wav' };
}

function requiredValue(value: string | undefined, label: string): string {
	if (!value || value.startsWith('-') || value.includes('\0')) throw new TypeError(`${label} requires a value.`);
	return value;
}

export async function readHeadlessMacroSource(path: string): Promise<string> {
	const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
	try {
		const info = await file.stat();
		if (!info.isFile()) throw new TypeError('The macro script must be a regular file.');
		if (info.size > MAX_SOURCE_BYTES) throw new RangeError('The macro script exceeds 256 KiB.');
		const buffer = Buffer.alloc(MAX_SOURCE_BYTES + 1);
		let size = 0;
		while (size < buffer.length) {
			const { bytesRead } = await file.read(buffer, size, buffer.length - size, size);
			if (bytesRead === 0) break;
			size += bytesRead;
		}
		if (size > MAX_SOURCE_BYTES) throw new RangeError('The macro script exceeds 256 KiB.');
		try {
			return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size));
		} catch {
			throw new TypeError('The macro script must be valid UTF-8.');
		}
	} finally {
		await file.close();
	}
}
