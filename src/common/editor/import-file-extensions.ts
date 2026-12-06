/* SPDX-License-Identifier: AGPL-3.0-only */

export const LEGACY_AUDIO_IMPORT_FILE_TYPES = Object.freeze({
	'.aa3': 'audio/x-oma', '.ac3': 'audio/ac3', '.aea': 'audio/x-aea', '.amr': 'audio/amr', '.ape': 'audio/ape',
	'.aptx': 'audio/aptx', '.aptx-hd': 'audio/aptx-hd', '.aptxhd': 'audio/aptx-hd',
	'.at3': 'audio/atrac3', '.awb': 'audio/amr-wb', '.eac3': 'audio/eac3', '.ec3': 'audio/eac3',
	'.g722': 'audio/g722', '.g723': 'audio/g723', '.g7231': 'audio/g723', '.g723_1': 'audio/g723',
	'.g726': 'audio/g726-32', '.g726le': 'audio/aal2-g726-32', '.g729': 'audio/g729',
	'.mlp': 'audio/vnd.dolby.mlp', '.mp1': 'audio/mpeg', '.mp+': 'audio/x-musepack', '.mpp': 'audio/x-musepack', '.mpa': 'audio/mpeg', '.oma': 'audio/x-oma',
	'.omg': 'audio/x-oma', '.rco': 'audio/g723', '.tco': 'audio/g723',
	'.thd': 'audio/vnd.dolby.mlp', '.truehd': 'audio/vnd.dolby.mlp',
});

export const REX_AUDIO_IMPORT_FILE_EXTENSIONS = Object.freeze(['.rcy', '.rex', '.rex2', '.rx2']);
export const SNDFILE_PCM_IMPORT_FILE_EXTENSIONS = Object.freeze([
	'.au', '.avr', '.caf', '.dwd', '.htk', '.iff', '.mat', '.mpc', '.paf', '.pvf', '.sds',
	'.sf', '.snd', '.sph', '.svx', '.txw', '.voc', '.w64', '.wve', '.xi',
]);
const REX_SUFFIXES: ReadonlySet<string> = new Set(REX_AUDIO_IMPORT_FILE_EXTENSIONS);

export function isRexImportFile(value: unknown): value is Blob {
	if (!(value instanceof Blob)) return false;
	const name = 'name' in value && typeof value.name === 'string' ? value.name.trim().toLowerCase() : '';
	return REX_SUFFIXES.has(name.slice(name.lastIndexOf('.')))
		|| (!isImportFileName(name) && /^audio\/(?:x-)?rex(?:;|$)/iu.test(value.type));
}

/** Workspace import identities shared by core admission and UI choosers. */
export const IMPORT_FILE_EXTENSIONS = Object.freeze([
	...Object.keys(LEGACY_AUDIO_IMPORT_FILE_TYPES),
	...REX_AUDIO_IMPORT_FILE_EXTENSIONS,
	...SNDFILE_PCM_IMPORT_FILE_EXTENSIONS,
	'.aac', '.aif', '.aifc', '.aiff', '.bw64', '.bwf', '.dts', '.dtshd', '.flac',
	'.m4a', '.m4v', '.mka', '.mkv', '.mov', '.mp2', '.mp3', '.mp4', '.oga', '.ogg', '.opus', '.rf64',
	'.sbc', '.spx', '.tta', '.wav', '.wave', '.wavpack', '.wb+', '.webm', '.wma', '.wv',
	'.cue', '.txt', '.srt', '.vtt', '.mid', '.midi', '.gro', '.edl', '.otio', '.fcpxml', '.omf', '.omfi', '.aaf', '.adl', '.adl.zip',
	'.ardour', '.scraft', '.scraftz',
	'.ptx', '.ptf', '.pts', '.nhsx', '.rpp',
] as const);

export const IMPORT_FILE_EXTENSION_LIST = IMPORT_FILE_EXTENSIONS.join(',');
const IMPORT_SUFFIXES: ReadonlySet<string> = new Set(IMPORT_FILE_EXTENSIONS);

/** A directory's suffix never supplies a file's format identity. */
export function isImportFileName(value: unknown): boolean {
	if (typeof value !== 'string') return false;
	const basename = value.slice(Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\')) + 1).toLowerCase();
	return basename.endsWith('.adl.zip') || IMPORT_SUFFIXES.has(basename.slice(basename.lastIndexOf('.')));
}
