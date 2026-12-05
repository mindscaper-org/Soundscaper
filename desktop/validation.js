import { basename, extname } from 'node:path';

import {
	ACCEPTED_PROJECT_FILE_EXTENSIONS,
	APP_HOST,
	APP_SCHEME,
	MAX_SAVE_BYTES,
	PROJECT_FILE_EXTENSION,
	SCAPE_PROJECT_MIME_TYPE,
	SUPPORTED_LOCALES,
} from './constants.js';

// Suffix-only forms, as the picker filters and `extname` comparisons want them.
const PROJECT_EXTENSIONS = Object.freeze(
	ACCEPTED_PROJECT_FILE_EXTENSIONS.map((extension) => extension.slice(1)),
);
const NATIVE_PROJECT_EXTENSION = PROJECT_FILE_EXTENSION.slice(1);
const WBPLUS_IMPORT_PURPOSES = new Set(['project', 'media', 'audio', 'audio-video']);
// Packaged main sources do not load renderer TypeScript. The import admission
// test checks this mirror against src/common/editor/import-file-extensions.ts.
const LEGACY_AUDIO_IMPORT_FILE_TYPES = Object.freeze({
	'.aa3': 'audio/x-oma', '.ac3': 'audio/ac3', '.aea': 'audio/x-aea', '.amr': 'audio/amr', '.ape': 'audio/ape',
	'.aptx': 'audio/aptx', '.aptx-hd': 'audio/aptx-hd', '.aptxhd': 'audio/aptx-hd',
	'.at3': 'audio/atrac3', '.awb': 'audio/amr-wb', '.eac3': 'audio/eac3', '.ec3': 'audio/eac3',
	'.g722': 'audio/g722', '.g723': 'audio/g723', '.g7231': 'audio/g723', '.g723_1': 'audio/g723',
	'.g726': 'audio/g726-32', '.g726le': 'audio/aal2-g726-32', '.g729': 'audio/g729',
	'.mlp': 'audio/vnd.dolby.mlp', '.mp1': 'audio/mpeg', '.mp+': 'audio/x-musepack', '.mpp': 'audio/x-musepack', '.mpa': 'audio/mpeg', '.oma': 'audio/x-oma',
	'.omg': 'audio/x-oma', '.rco': 'audio/g723', '.tco': 'audio/g723',
	'.thd': 'audio/vnd.dolby.mlp', '.truehd': 'audio/vnd.dolby.mlp',
});
const LEGACY_AUDIO_IMPORT_EXTENSIONS = Object.keys(LEGACY_AUDIO_IMPORT_FILE_TYPES).map(extension => extension.slice(1));
const SNDFILE_PCM_IMPORT_TYPES = Object.freeze({
	'.avr': 'audio/x-avr', '.dwd': 'audio/x-dwd', '.htk': 'audio/x-htk', '.mat': 'application/x-matlab-data',
	'.mpc': 'audio/x-mpc2k', '.pvf': 'audio/x-pvf', '.svx': 'audio/x-svx', '.txw': 'audio/x-txw',
	'.wve': 'audio/x-wve', '.xi': 'audio/x-xi',
	'.caf': 'audio/x-caf', '.iff': 'audio/x-svx', '.paf': 'audio/x-paris', '.sds': 'audio/x-midi-sample-dump',
	'.sf': 'audio/x-ircam', '.sph': 'audio/x-nist', '.voc': 'audio/x-voc', '.w64': 'audio/x-wave64',
});
const SNDFILE_PCM_IMPORT_EXTENSIONS = Object.keys(SNDFILE_PCM_IMPORT_TYPES).map(extension => extension.slice(1));
const SNDFILE_EXPORT_EXTENSIONS = ['aifc', 'au', 'avr', 'caf', 'htk', 'iff', 'mat', 'mpc', 'paf', 'pvf', 'raw', 'rf64', 'sds', 'sf', 'sph', 'voc', 'w64', 'wve', 'xi'];
const REX_IMPORT_EXTENSIONS = Object.freeze(['rcy', 'rex', 'rex2', 'rx2']);
const AUDIO_IMPORT_EXTENSIONS = Object.freeze([
	...LEGACY_AUDIO_IMPORT_EXTENSIONS, ...REX_IMPORT_EXTENSIONS, ...SNDFILE_PCM_IMPORT_EXTENSIONS,
	'aac', 'aif', 'aifc', 'aiff', 'au', 'bw64', 'bwf', 'dts', 'dtshd', 'flac', 'm4a', 'mka', 'mp2', 'mp3', 'oga', 'ogg', 'opus', 'rf64', 'sd2', 'snd', 'wav', 'wave', 'wavpack', 'webm', 'wma', 'wv',
]);
const MEDIA_IMPORT_EXTENSIONS = Object.freeze([
	...LEGACY_AUDIO_IMPORT_EXTENSIONS, ...REX_IMPORT_EXTENSIONS, ...SNDFILE_PCM_IMPORT_EXTENSIONS,
	'aac', 'aif', 'aifc', 'aiff', 'au', 'bw64', 'bwf', 'cue', 'dts', 'dtshd', 'edl', 'otio', 'fcpxml', 'omf', 'omfi', 'aaf', 'adl', 'zip', 'flac', 'gro', 'm4a', 'm4v', 'mid', 'midi', 'mka', 'mkv', 'mov', 'mp2', 'mp3', 'mp4',
	'oga', 'ogg', 'opus', 'rf64', 'sd2', 'snd', 'srt', 'txt', 'vtt', 'wav', 'wave', 'wavpack', 'webm', 'wma', 'wv',
	'ardour', 'scraft', 'scraftz',
	'ptx', 'ptf', 'pts', 'nhsx', 'rpp',
]);
const AUDIO_VIDEO_IMPORT_EXTENSIONS = Object.freeze(MEDIA_IMPORT_EXTENSIONS.filter(
	(extension) => !['cue', 'gro', 'mid', 'midi', 'srt', 'txt', 'vtt', 'edl', 'otio', 'fcpxml', 'omf', 'omfi', 'aaf', 'adl', 'zip', 'ardour', 'scraft', 'scraftz', 'ptx', 'ptf', 'pts', 'nhsx', 'rpp'].includes(extension),
));
const PROJECT_OPEN_EXTENSIONS = Object.freeze([
	...new Set([...PROJECT_EXTENSIONS, 'aup', 'aup3', 'aup4', 'aup4unsaved', 'dawproject', 'ses', 'sesx', ...MEDIA_IMPORT_EXTENSIONS]),
]);

const NATIVE_LEGACY_VIDEO_EXTENSIONS = Object.freeze([
	'h261', 'h262', 'h263', 'h264', '264', 'avc', 'm2v', 'mpv', 'mpeg', 'mpg', 'm2p', 'vob',
	'ts', 'm2t', 'mts', 'm2ts', 'avi', '3gp', '3g2', 'mkv', 'mov', 'mp4',
]);

const FILE_PURPOSES = Object.freeze({
	scape: Object.freeze({
		extensions: PROJECT_EXTENSIONS,
		filters: Object.freeze([{ name: 'Scape project files', extensions: PROJECT_EXTENSIONS }]),
	}),
	project: Object.freeze({
		// Every product opens every product's projects; only saving is native.
		extensions: PROJECT_OPEN_EXTENSIONS,
		filters: Object.freeze([{
			name: 'Projects, audio, MIDI, video, CUE sheets, and labels',
			extensions: [...PROJECT_OPEN_EXTENSIONS],
		}]),
	}),
	audio: Object.freeze({
		extensions: AUDIO_IMPORT_EXTENSIONS,
		filters: Object.freeze([{ name: 'Audio', extensions: [...AUDIO_IMPORT_EXTENSIONS] }]),
	}),
	'legacy-video': Object.freeze({
		extensions: NATIVE_LEGACY_VIDEO_EXTENSIONS,
		filters: Object.freeze([{ name: 'H.26x and MPEG-2 video', extensions: NATIVE_LEGACY_VIDEO_EXTENSIONS }]),
	}),
	cineform: Object.freeze({ extensions: ['mov'], filters: [{ name: 'CineForm MOV', extensions: ['mov'] }] }),
	video: Object.freeze({
		extensions: Object.freeze(['m4v', 'mkv', 'mov', 'mp4', 'webm']),
		filters: Object.freeze([{ name: 'Video', extensions: ['m4v', 'mkv', 'mov', 'mp4', 'webm'] }]),
	}),
	media: Object.freeze({
		extensions: MEDIA_IMPORT_EXTENSIONS,
		filters: Object.freeze([{ name: 'Audio, MIDI, video, CUE sheets, and labels', extensions: [...MEDIA_IMPORT_EXTENSIONS] }]),
	}),
	'audio-video': Object.freeze({
		extensions: AUDIO_VIDEO_IMPORT_EXTENSIONS,
		filters: Object.freeze([{ name: 'Audio and video', extensions: [...AUDIO_VIDEO_IMPORT_EXTENSIONS] }]),
	}),
	image: Object.freeze({
		extensions: Object.freeze(['jpg', 'jpeg', 'jpe', 'jfif', 'png', 'apng', 'gif', 'webp', 'bmp']),
		filters: Object.freeze([{ name: 'Images', extensions: ['jpg', 'jpeg', 'jpe', 'jfif', 'png', 'apng', 'gif', 'webp', 'bmp'] }]),
	}),
	labels: Object.freeze({
		extensions: Object.freeze(['srt', 'txt', 'vtt', 'webvtt', 'ttml', 'imsc', 'xml']),
		filters: Object.freeze([{ name: 'Labels and captions', extensions: ['srt', 'txt', 'vtt', 'webvtt', 'ttml', 'imsc', 'xml'] }]),
	}),
	lut: Object.freeze({
		extensions: Object.freeze(['cube']),
		filters: Object.freeze([{ name: 'Cube LUT', extensions: ['cube'] }]),
	}),
});

const MACRO_PROGRAM_SAVE = Object.freeze({
	defaultExtension: 'soundscapemacro',
	filters: [{ name: 'Soundscaper macro program', extensions: ['soundscapemacro'] }],
});

const SAVE_PURPOSES = Object.freeze({
	project: Object.freeze({
		defaultExtension: NATIVE_PROJECT_EXTENSION,
		filters: [{ name: 'Scape project', extensions: [NATIVE_PROJECT_EXTENSION] }],
	}),
	// A cross-product handoff writes the *destination* family's project, so its
	// panel has to admit every accepted suffix rather than the one this build saves.
	'project-copy': Object.freeze({
		defaultExtension: NATIVE_PROJECT_EXTENSION,
		filters: [{ name: 'Scape projects', extensions: [...PROJECT_EXTENSIONS] }],
	}),
	aup3: Object.freeze({ defaultExtension: 'aup3', filters: [{ name: 'Audacity 3 project', extensions: ['aup3'] }] }),
	aup4: Object.freeze({ defaultExtension: 'aup4', filters: [{ name: 'Audacity interchange', extensions: ['aup4'] }] }),
	'audacity-recovery': Object.freeze({ defaultExtension: 'aup4', filters: [{ name: 'Recovered Audacity project', extensions: ['aup3', 'aup4'] }] }),
	'audio-pcm-mix': Object.freeze({
		defaultExtension: 'wav',
		filters: [{ name: 'WAV and AIFF audio mix', extensions: ['wav', 'aif', 'aiff'] }],
	}),
	'audio-sd2': Object.freeze({ defaultExtension: 'sd2', filters: [{ name: 'Sound Designer II audio', extensions: ['sd2'] }] }),
	audio: Object.freeze({
		defaultExtension: 'wav',
		filters: [
			{ name: 'Audio and stem archives', extensions: ['7z', 'aac', 'aif', 'aiff', 'ape', 'flac', 'm4a', 'mp2', 'mp3', 'ogg', 'opus', 'wav', 'webm', 'wv', 'zip', ...SNDFILE_EXPORT_EXTENSIONS] },
			{ name: 'All files', extensions: ['*'] },
		],
	}),
	cineform: Object.freeze({ extensions: ['mov'], filters: [{ name: 'CineForm MOV', extensions: ['mov'] }] }),
	video: Object.freeze({
		defaultExtension: 'mp4',
		filters: [
			{ name: 'Video', extensions: ['mp4', 'mov', 'webm'] },
			{ name: 'All files', extensions: ['*'] },
		],
	}),
	media: Object.freeze({
		defaultExtension: 'mp4',
		filters: [
			{ name: 'Audio and video', extensions: ['7z', 'aac', 'aif', 'aiff', 'ape', 'flac', 'm4a', 'mp2', 'mp3', 'mp4', 'mpc', 'mov', 'ogg', 'opus', 'wav', 'webm', 'wv', 'zip'] },
			{ name: 'All files', extensions: ['*'] },
		],
	}),
	labels: Object.freeze({ defaultExtension: 'txt', filters: [{ name: 'Labels and captions', extensions: ['txt', 'srt', 'vtt', 'ttml', 'json'] }] }),
	preset: Object.freeze({ defaultExtension: 'json', filters: [{ name: 'Soundscaper preset', extensions: ['json'] }] }),
	macro: Object.freeze({ defaultExtension: 'txt', filters: [{ name: 'Audacity macro', extensions: ['txt'] }] }),
	report: Object.freeze({ defaultExtension: 'json', filters: [{ name: 'Analysis report', extensions: ['json'] }] }),
	'attribution-csv': Object.freeze({
		defaultExtension: 'csv',
		filters: [{ name: 'Attribution list', extensions: ['csv'] }],
	}),
	// One purpose for the whole 6C-1 profile family, so OTIO and FCPXML land
	// here rather than each adding a purpose of its own.
	interchange: Object.freeze({
		defaultExtension: 'edl',
		filters: [{ name: 'Edit interchange', extensions: ['edl', 'otio', 'fcpxml', 'omf', 'omfi', 'aaf', 'adl', 'zip', 'xml', 'dawproject', 'mid', 'midi', 'gro'] }],
	}),
	translation: Object.freeze({
		defaultExtension: 'json',
		filters: [{ name: 'Community translations', extensions: ['json', 'zip'] }],
	}),
});

const MIME_TYPES = Object.freeze({
	...LEGACY_AUDIO_IMPORT_FILE_TYPES,
	...SNDFILE_PCM_IMPORT_TYPES,
	// Every accepted project suffix carries the one shared Scape media type.
	...Object.fromEntries(ACCEPTED_PROJECT_FILE_EXTENSIONS.map(
		(extension) => [extension, SCAPE_PROJECT_MIME_TYPE],
	)),
	'.7z': 'application/x-7z-compressed',
	'.aac': 'audio/aac',
	'.aif': 'audio/aiff',
	'.aifc': 'audio/aiff',
	'.aiff': 'audio/aiff',
	'.au': 'audio/basic',
	'.apng': 'image/png',
	'.aup3': 'application/x-audacity-project',
	'.aup4': 'application/vnd.audacity.aup4',
	'.aup4unsaved': 'application/vnd.audacity.aup4',
	'.bw64': 'audio/bw64',
	'.bwf': 'audio/wav',
	'.bmp': 'image/bmp',
	'.cue': 'application/x-cue',
	'.csv': 'text/csv',
	'.edl': 'text/plain',
	'.fcpxml': 'application/xml',
	'.flac': 'audio/flac',
	'.gif': 'image/gif',
	'.gro': 'text/plain',
	'.jpeg': 'image/jpeg',
	'.jpg': 'image/jpeg',
	'.jpe': 'image/jpeg',
	'.jfif': 'image/jpeg',
	'.m4a': 'audio/mp4',
	'.m4v': 'video/mp4',
	'.mid': 'audio/midi',
	'.midi': 'audio/midi',
	'.mka': 'audio/x-matroska',
	'.mkv': 'video/x-matroska',
	'.mov': 'video/quicktime',
	'.wb+': 'audio/amr-wb+',
	'.dts': 'audio/vnd.dts',
	'.dtshd': 'audio/vnd.dts.hd',
	'.mp2': 'audio/mpeg',
	'.mp3': 'audio/mpeg',
	'.mp4': 'video/mp4',
	'.oga': 'audio/ogg',
	'.ogg': 'audio/ogg',
	'.opus': 'audio/ogg; codecs=opus',
	'.png': 'image/png',
	'.otio': 'application/json',
	'.rcy': 'audio/x-rex',
	'.rex': 'audio/x-rex',
	'.rex2': 'audio/x-rex',
	'.rf64': 'audio/rf64',
	'.rx2': 'audio/x-rex',
	'.rpp': 'text/plain',
	'.ses': 'application/octet-stream',
	'.sesx': 'application/xml',
	'.ardour': 'application/xml', '.nhsx': 'application/xml',
	'.scraft': 'application/json',
	'.scraftz': 'application/zip',
	'.snd': 'audio/basic',
	'.srt': 'application/x-subrip',
	'.txt': 'text/plain',
	'.vtt': 'text/vtt',
	'.wav': 'audio/wav',
	'.wave': 'audio/wav',
	'.wavpack': 'audio/wavpack',
	'.webm': 'video/webm',
	'.webp': 'image/webp',
	'.wma': 'audio/x-ms-wma',
	'.wv': 'audio/x-wavpack',
});

export function assertAppUrl(candidate) {
	let url;
	try {
		url = new URL(String(candidate || ''));
	} catch {
		throw new Error('Untrusted renderer URL');
	}
	if (url.protocol !== `${APP_SCHEME}:` || url.hostname !== APP_HOST || url.port || url.username || url.password) {
		throw new Error('Untrusted renderer URL');
	}
	return url;
}

export function isAppUrl(candidate) {
	try {
		assertAppUrl(candidate);
		return true;
	} catch {
		return false;
	}
}

export function assertEditorDocumentUrl(candidate) {
	const url = assertAppUrl(candidate);
	if (url.hash || url.pathname !== '/') throw new Error('Untrusted renderer document');
	if (url.search) {
		const projectIds = url.searchParams.getAll('project');
		if (url.searchParams.size !== 1 || projectIds.length !== 1
			|| !/^[a-z0-9_-]{1,256}$/iu.test(projectIds[0])) {
			throw new Error('Untrusted renderer document');
		}
	}
	return url;
}

export function isEditorDocumentUrl(candidate) {
	try {
		assertEditorDocumentUrl(candidate);
		return true;
	} catch {
		return false;
	}
}

export function validateFileChoice(value, wbPlusImportEnabled = false) {
	const purpose = String(value?.purpose || '');
	if (!Object.hasOwn(FILE_PURPOSES, purpose)) throw new TypeError('Unsupported file-open purpose');
	const definition = FILE_PURPOSES[purpose];
	const extraExtensions = wbPlusImportEnabled && WBPLUS_IMPORT_PURPOSES.has(purpose) ? ['wb+'] : [];
	return {
		purpose,
		multiple: purpose !== 'cineform' && value?.multiple === true,
		filters: definition.filters.map((filter) => ({ ...filter, extensions: [...filter.extensions, ...extraExtensions] })),
		extensions: extraExtensions.length ? [...definition.extensions, ...extraExtensions] : definition.extensions,
	};
}

export function acceptsFile(purpose, filePath, wbPlusImportEnabled = false) {
	if (!Object.hasOwn(FILE_PURPOSES, purpose)) return false;
	const definition = FILE_PURPOSES[purpose];
	const extension = extname(String(filePath || '')).slice(1).toLowerCase();
	if (extension === 'sd2' && basename(filePath).startsWith('._')) return false;
	if (extension === 'wb+') return wbPlusImportEnabled && WBPLUS_IMPORT_PURPOSES.has(purpose);
	if (extension === 'zip' && ['project', 'media'].includes(purpose)) return /\.adl\.zip$/iu.test(String(filePath));
	return definition.extensions.includes(extension);
}

export function validateSaveChoice(value) {
	const purpose = String(value?.purpose || '');
	if (!Object.hasOwn(SAVE_PURPOSES, purpose)) throw new TypeError('Unsupported save purpose');
	const purposeDefinition = SAVE_PURPOSES[purpose];
	const suggestedName = sanitizeSuggestedName(value?.suggestedName, `untitled.${purposeDefinition.defaultExtension}`);
	const definition = purpose === 'macro' && extname(suggestedName).toLowerCase() === '.soundscapemacro'
		? MACRO_PROGRAM_SAVE : purposeDefinition;
	return {
		purpose,
		suggestedName: ensureExtension(suggestedName, definition.defaultExtension),
		filters: definition.filters.map((filter) => ({ ...filter, extensions: [...filter.extensions] })),
	};
}

export function validateDeclaredSize(value) {
	if (typeof value !== 'number') throw new RangeError('Invalid save size');
	const size = value;
	if (!Number.isSafeInteger(size) || size < 0 || size > MAX_SAVE_BYTES) throw new RangeError('Invalid save size');
	return size;
}

export function resolveLocale(candidates, supported = SUPPORTED_LOCALES) {
	const supportedByLower = new Map(supported.map((locale) => [locale.toLowerCase(), locale]));
	for (const candidate of Array.isArray(candidates) ? candidates : [candidates]) {
		const canonical = canonicalLocale(candidate);
		if (!canonical) continue;
		const exact = supportedByLower.get(canonical.toLowerCase());
		if (exact) return exact;
		const language = canonical.split('-')[0].toLowerCase();
		const match = supported.find((locale) => locale.split('-')[0].toLowerCase() === language);
		if (match) return match;
	}
	return supported.includes('en') ? 'en' : supported[0];
}

export function validateLocale(value) {
	const locale = String(value || '');
	const resolved = SUPPORTED_LOCALES.find((candidate) => candidate.toLowerCase() === locale.toLowerCase());
	if (!resolved) throw new RangeError('Unsupported locale');
	return resolved;
}

export function mimeTypeForPath(filePath) {
	return MIME_TYPES[extname(String(filePath || '')).toLowerCase()] || 'application/octet-stream';
}

function sanitizeSuggestedName(value, fallback) {
	const candidate = String(value || '').trim().replace(/[\u0000-\u001f<>:"/\\|?*]/gu, '-').replace(/[. ]+$/u, '');
	if (!candidate || candidate === '.' || candidate === '..') return fallback;
	const suppliedExtension = extname(candidate);
	const extension = suppliedExtension || extname(fallback);
	const stem = suppliedExtension ? candidate.slice(0, -suppliedExtension.length) : candidate;
	let prefix = '';
	for (const character of stem) {
		const next = `${prefix}${character}${extension}`;
		if (next.length > 180 || Buffer.byteLength(next, 'utf8') > 255) break;
		prefix += character;
	}
	const trimmed = prefix.replace(/[. ]+$/u, '');
	return trimmed ? `${trimmed}${extension}` : fallback;
}

function ensureExtension(name, extension) {
	return extname(name) ? name : `${name}.${extension}`;
}

function canonicalLocale(value) {
	const candidate = String(value || '').trim().replaceAll('_', '-');
	if (!candidate) return null;
	try {
		return Intl.getCanonicalLocales(candidate)[0] || null;
	} catch {
		return null;
	}
}
