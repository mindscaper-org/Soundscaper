/* SPDX-License-Identifier: AGPL-3.0-only */

import { ACCEPTED_PROJECT_FILE_EXTENSION_LIST, isProjectFileName } from '../../../project-file-extensions.ts';
import { isScapeProjectFile } from '../../scape-project-format.ts';
import { IMPORT_FILE_EXTENSION_LIST, isImportFileName } from '../../import-file-extensions.ts';
import { TIMELINE_INTERCHANGE_EXTENSION_LIST, isTimelineInterchangeFile } from '../../timeline-interchange-file.ts';

// The workspace routes single files and dropped batches through the same
// classifier, so both reach it from this one module.
export { isProjectFileName };

const VIDEO_IMPORT_MIME_TYPES = ['video/mp4', 'video/quicktime', 'video/x-m4v', 'video/webm', 'video/matroska', 'video/x-matroska'];
export const WORKSPACE_PROJECT_FILE_ACCEPT = `${ACCEPTED_PROJECT_FILE_EXTENSION_LIST},.aup,.aup3,.aup4,.aup4unsaved,.dawproject,${TIMELINE_INTERCHANGE_EXTENSION_LIST},application/vnd.soundscaper.scape+zip,application/x-audacity-project,application/vnd.audacity.aup4`;
export const WORKSPACE_IMPORT_FILE_ACCEPT = `audio/*,${VIDEO_IMPORT_MIME_TYPES.join(',')},application/ogg,application/x-ogg,${IMPORT_FILE_EXTENSION_LIST},application/x-cue,text/plain,text/vtt,application/x-subrip`;
export const WORKSPACE_OPEN_FILE_ACCEPT = `${WORKSPACE_PROJECT_FILE_ACCEPT},${WORKSPACE_IMPORT_FILE_ACCEPT}`;

const LEGACY_AUDACITY_PROJECT_PATTERN = /\.(?:aup|aup3|aup4|aup4unsaved|dawproject|sesx?)$/iu;
const LABEL_PATTERN = /\.(?:srt|txt|vtt)$/iu;
const CUE_PATTERN = /\.cue$/iu;
const LABEL_MIME_TYPES = new Set(['text/plain', 'text/vtt', 'application/x-subrip']);

export function isWorkspaceImportFile(file) {
	const name = String(file?.name || '').toLowerCase();
	const type = String(file?.type || '').split(';', 1)[0].trim().toLowerCase();
	return isImportFileName(name) || type.startsWith('audio/')
		|| type === 'application/ogg' || type === 'application/x-ogg'
		|| VIDEO_IMPORT_MIME_TYPES.includes(type)
		|| LABEL_MIME_TYPES.has(type) || type === 'application/x-cue';
}

export function partitionWorkspaceFiles(files) {
	const selectedFiles = [...(files || [])];
	const hasLegacyCompanions = selectedFiles.some((file) => /\.(?:auf?|wav|wave|bw64|rf64|aif|aiff|aifc)$/iu.test(file?.name || ''));
	const projects = [];
	const media = [];
	const labels = [];
	const cues = [];
	for (const file of selectedFiles) {
		const name = file?.name || '';
		const type = String(file?.type || '').split(';', 1)[0].trim().toLowerCase();
		const mimeFallback = !isImportFileName(name);
		if (hasLegacyCompanions && /\.aup$/iu.test(name)) media.push(file);
		else if (isScapeProjectFile(file) || LEGACY_AUDACITY_PROJECT_PATTERN.test(name) || isTimelineInterchangeFile(name)) projects.push(file);
		else if (LABEL_PATTERN.test(name) || (mimeFallback && LABEL_MIME_TYPES.has(type))) labels.push(file);
		else if (CUE_PATTERN.test(name) || (mimeFallback && type === 'application/x-cue')) cues.push(file);
		else media.push(file);
	}
	return { projects, media, labels, cues };
}
