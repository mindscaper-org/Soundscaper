/* SPDX-License-Identifier: AGPL-3.0-only */

// The Audacity importer has already projected clip timing, audio, envelopes and
// rack state into the canonical project. These records belong to interchange.
export function hasOnlyAudacityProjectMetadata(value: unknown): boolean {
	return hasOnlyMetadata(value, {
		aup4RootTemplate: entry => opaqueNode(entry, 'project'),
		aup4RootAttributes: entries => Array.isArray(entries) && entries.every(entry => record(entry)?.kind === 'attribute'),
		aup4MasterEffectsContentIndex: Number.isSafeInteger,
		aup4UnknownNodes: entries => Array.isArray(entries) && entries.every(entry => opaqueNode(entry)),
		aup4MasterEffects: entry => entry === null || opaqueNode(entry, 'effects'),
	});
}

export function isAudacitySourceMetadata(key: string, value: unknown): boolean {
	return (key === 'aup4Sequence' && opaqueNode(value, 'sequence'))
		|| (key === 'aup4ChannelSequences' && opaqueNodes(value, 'sequence'));
}

export function hasOnlyAudacityTrackMetadata(value: Record<string, unknown>): boolean {
	return hasOnlyMetadata(value, {
		aup4WaveTracks: entries => opaqueNodes(entries, 'wavetrack'),
		aup4TrackColor: entry => Number.isSafeInteger(record(entry)?.value) && typeof record(entry)?.color === 'string',
		effects: entries => opaqueNodes(value.aup4WaveTracks, 'wavetrack') && opaqueNodes(entries, 'effects'),
	});
}

export function hasOnlyAudacityClipMetadata(value: Record<string, unknown>): boolean {
	return hasOnlyMetadata(value, {
		aup4WaveClip: entry => opaqueNode(entry, 'waveclip'),
		aup4WaveClips: entries => opaqueNodes(entries, 'waveclip'),
		aup4PitchAndSpeedPreset: entry => Number.isSafeInteger(record(entry)?.value) && typeof record(entry)?.preserveFormants === 'boolean',
		aup4Envelope: entry => entry === null || opaqueNode(record(entry)?.node, 'envelope'),
		audacityCutLineCount: entry => typeof entry === 'number' && Number.isSafeInteger(entry) && entry > 0,
	});
}

function hasOnlyMetadata(value: unknown, fields: Record<string, (entry: unknown) => boolean>): boolean {
	const extensions = record(value);
	return extensions !== null && Object.entries(extensions).every(([key, entry]) => Object.hasOwn(fields, key) && fields[key]!(entry));
}

function opaqueNodes(value: unknown, name: string): boolean {
	return Array.isArray(value) && value.every(entry => entry === null || opaqueNode(entry, name));
}

function opaqueNode(value: unknown, name?: string): boolean {
	const entry = record(value);
	const node = record(entry?.node);
	return entry?.kind === 'node' && typeof node?.name === 'string' && (name === undefined || node.name === name) && Array.isArray(node.content);
}

function record(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
