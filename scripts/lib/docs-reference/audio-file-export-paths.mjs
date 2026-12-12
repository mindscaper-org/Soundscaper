/* SPDX-License-Identifier: AGPL-3.0-only */

/** Derive documented export choices from the dialog's own option model. */
export function createAudioFileExportPaths({
	audioFormats, sd2, copy, formatOptions, headerOptions, formatValue, headerValue, codecMode,
	sampleFormatOptions, browserCapabilities,
}) {
	const formats = formatOptions(copy, true);
	const headers = headerOptions(copy, true);
	const uncompressed = formatValue('wav');
	const waveEncodings = sampleFormatOptions('wav', true, copy);
	const browser = browserCapabilities(true).formats;
	const browserWithoutAac = browserCapabilities(false).formats;
	const paths = new Map();

	for (const { id } of [...Object.values(audioFormats), sd2]) {
		if (id === 'custom-ffmpeg') continue;
		if (paths.has(id)) throw new Error(`Duplicate audio export format: ${id}.`);
		const group = formatValue(id);
		const choices = [exportChoice(copy.format, group, formats, id)];
		if (group === uncompressed) {
			const header = headerValue(id);
			choices.push(exportChoice(copy.exportAudioHeader, header, headers, id));
			if (header !== id) choices.push(exportChoice(copy.exportAudioEncoding, id, waveEncodings, id));
		} else {
			const mode = codecMode(id, true, copy);
			if (mode) choices.push(exportChoice(mode.label, id, mode.options, id));
			else if (group !== id) throw new Error(`Audio export format ${id} has no dialog field for its format group.`);
		}
		paths.set(id, { choices, availability: exportAvailability(id, sd2.id, browser, browserWithoutAac) });
	}
	// Raw audio uses a separate encoding selector. VOX has a recognized input
	// format and a guide of its own, but the writer still uses the raw container.
	const raw = paths.get('raw');
	const voxEncoding = exportChoice(copy.exportAudioEncoding, 'vox', sampleFormatOptions('raw', true, copy), 'vox');
	paths.set('vox', { ...raw, choices: [...raw.choices, voxEncoding] });

	return paths;
}

function exportChoice(field, value, options, id) {
	const option = options.find((entry) => entry.value === value && !entry.disabled)?.label;
	if (typeof field !== 'string' || !field || typeof option !== 'string' || !option) {
		throw new Error(`Audio export format ${id} has no reviewed choice for ${value}.`);
	}
	return [field, option];
}

function exportAvailability(id, sd2Id, browser, browserWithoutAac) {
	if (id === sd2Id) return 'Use Soundscaper Desktop for this export.';
	if (!browser[id] || !browserWithoutAac[id]) throw new Error(`Audio export format ${id} lacks browser capability evidence.`);
	if (!browser[id].available) return 'Use Soundscaper Desktop for this export.';
	if (!browserWithoutAac[id].available) return 'On the web, this export requires a browser with WebCodecs AAC encoding.';
	return null;
}
