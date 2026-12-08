const LABEL_EXPORT_COPY_ENTRIES = Object.freeze([
	['exportLabelsTxt', 'As Audacity TXT'],
	['exportLabelsSrt', 'As SubRip (SRT)'],
	['exportLabelsVtt', 'As WebVTT'],
	['exportLabelsPodcastJson', 'As Podcast 2.0 chapters (JSON)'],
	['embedLabelChapters', 'Embed chapters'],
	['embedLabelChaptersHint', 'Write the selected markers or labels as chapters or cues in the exported file. Display depends on the player.'],
	['embedLabelChaptersNoLabels', 'Add markers or labels in the export range to embed chapters.'],
	['embeddedChapterTrack', 'Chapter track'],
	['embeddedChapterAllLabelTracks', 'All label tracks'],
	['numberedLabelTrack', '{name} (track {number})'],
	['embedLabelChaptersOtherSource', 'Choose a chapter track with markers or labels in the export range.'],
	['embeddedChapterTrackOutsideRange', '{name} (outside export range)'],
	['embeddedChapterTrackIncompatible', '{name} (incompatible with format)'],
	['embedLabelChaptersMp3Timing', 'MP3 stores chapter times in milliseconds. Use distinct start and end times within the ID3 time limit, or choose another format.'],
	['embedLabelChaptersM4aConstraints', 'M4A requires contiguous chapters ending with the audio, with up to 255 chapters and 255 UTF-8 bytes per title. Adjust the labels or try MP3.'],
	['embedLabelChaptersCueConstraints', 'The selected track does not fit this format’s cue metadata limits. Choose a different track or format.'],
]);

export const LABEL_EXPORT_COPY_BY_LOCALE = Object.freeze({
	en: Object.freeze(Object.fromEntries(LABEL_EXPORT_COPY_ENTRIES.map(([key, en]) => [key, en]))),
});
