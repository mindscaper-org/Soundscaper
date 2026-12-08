/* SPDX-License-Identifier: AGPL-3.0-only */
import { readSubprojectLinks, validateSubprojectLinks } from '../subprojects.ts';
import { remapClipSourceReference } from '../clip-source-stretch-memory.ts';
import { remapTrackPlaylistSourceIds } from '../track-playlist-media.ts';
import { addSource } from './project-source-record-runtime.js';
import type { SubprojectCommand } from './subproject.ts';

/** Each refresh installs a new immutable body; snapshots and undo keep the old source. */
export function applySubprojectCommand(value: object, command: SubprojectCommand): void {
	const project = value as Record<string, unknown>;
	if (project.schemaFamily !== 'soundscaper') throw new RangeError('Subprojects require a Soundscaper project.');
	const links = readSubprojectLinks(project);
	const id = command.type === 'subproject/install' || command.type === 'subproject/relink' ? command.link.id : command.expected.id;
	const current = links.find(link => link.id === id) ?? null;
	if (JSON.stringify(current) !== JSON.stringify(command.expected)) throw new RangeError('The subproject link changed before publication.');
	const metadata = project.metadata as Record<string, unknown>;
	if (command.type === 'subproject/detach') {
		metadata.subprojects = links.filter(link => link.id !== id);
		return;
	}
	if (command.type === 'subproject/follow') {
		if (typeof command.followLatest !== 'boolean') throw new TypeError('A subproject update mode is required.');
		metadata.subprojects = links.map(link => link.id === id ? { ...link, followLatest: command.followLatest } : link);
		return;
	}
	const { link, source } = command;
	if (current && ((command.type !== 'subproject/relink' && (current.projectId !== link.projectId || current.libraryId !== link.libraryId))
		|| current.sampleRate !== link.sampleRate || current.channelCount !== link.channelCount || current.frameCount !== link.frameCount)) {
		throw new RangeError('A proxy refresh must preserve its project identity and published range geometry.');
	}
	if (source.id !== link.sourceId) throw new RangeError('A refreshed proxy requires its immutable source.');
	const sources = project.sources as Record<string, unknown>[];
	const existing = sources.find(candidate => candidate.id === link.sourceId);
	const metadataOnly = command.type === 'subproject/install' && current?.sourceId === link.sourceId
		&& current.title !== link.title && current.followLatest === link.followLatest;
	if (existing && ((current && !metadataOnly) || Object.entries(source).some(([key, entry]) => JSON.stringify(existing[key]) !== JSON.stringify(entry)))) throw new RangeError('The proxy source already exists.');
	if (metadataOnly && !existing) throw new RangeError('The installed proxy source is missing.');
	if (!existing) addSource(project, source);
	metadata.subprojects = current
		? links.map(candidate => candidate.id === id ? { ...link } : candidate)
		: [...links, { ...link }];
	validateSubprojectLinks(project);
	if (current && !metadataOnly) {
		const bin = project.projectBin as { clips?: Record<string, unknown>[] } | undefined;
		const replaced = new Map([[current.sourceId, link.sourceId]]);
		for (const clip of [...project.clips as Record<string, unknown>[], ...bin?.clips ?? []]) {
			remapClipSourceReference(clip, replaced);
		}
		remapTrackPlaylistSourceIds(project, replaced);
	}
}

export function createSubprojectCommandHandlers() {
	return { 'subproject/install': applySubprojectCommand, 'subproject/relink': applySubprojectCommand, 'subproject/follow': applySubprojectCommand, 'subproject/detach': applySubprojectCommand };
}
