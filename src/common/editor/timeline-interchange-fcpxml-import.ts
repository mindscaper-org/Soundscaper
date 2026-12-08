/* SPDX-License-Identifier: AGPL-3.0-only */

import { parseXmlDocument, childElement, childElements, type XmlElement } from './dawproject-xml.ts';
import { addRationals, subtractRationals, divideRationals, compareRationals, multiplyRationals, normalizeRational, roundRational, type Rational } from './timeline-time.ts';
import { timelineImportIssue, timelineInterchangeMediaName, TIMELINE_INTERCHANGE_MAXIMUM_DEPTH, TIMELINE_INTERCHANGE_MAXIMUM_ITEMS,
	type TimelineInterchangeDocument, type TimelineInterchangeMedia, type TimelineInterchangeTrack, type TimelineInterchangeClip } from './timeline-interchange-types.ts';
import { fcpxmlChildWindows, fcpxmlVisibleMediaRange, type FcpxmlImportRanges, type FcpxmlImportWindows } from './fcpxml-import-ranges.ts';
import { nativeInterchangePictureOrder } from './interchange-painter-order.ts';
import { fcpxmlAudioComponentState, type FcpxmlAudioComponentState } from './fcpxml-import-audio-components.ts';

const ZERO = Object.freeze({ num: 0, den: 1 });
const TIMED_ELEMENTS = new Set(['asset-clip', 'clip', 'video', 'audio', 'gap', 'ref-clip', 'sync-clip', 'mc-clip', 'title', 'transition']);

export function parseFcpxmlTimeline(text: string): TimelineInterchangeDocument {
	const root = parseXmlDocument(text, undefined, { allowedSimpleDoctype: 'fcpxml' });
	if (root.name !== 'fcpxml') throw new TypeError('The XML document is not FCPXML.');
	const issues: TimelineInterchangeDocument['issues'][number][] = [];
	const resources = new Map<string, XmlElement>();
	for (const item of childElement(root, 'resources')?.children ?? []) {
		const id = item.attributes.id;
		if (!id) continue;
		if (resources.has(id)) throw new TypeError(`Duplicate FCPXML resource ID: ${id}.`);
		resources.set(id, item);
	}
	const projects = descendants(root, 'project');
	const project = projects[0];
	const sequence = project ? childElement(project, 'sequence') : descendants(root, 'sequence')[0];
	if (!sequence) throw new TypeError('The FCPXML document has no project sequence.');
	if (projects.length > 1) issues.push(timelineImportIssue('fcpxml', 'additional-projects-omitted', 'Only the first FCPXML project sequence is imported.'));
	const format = resources.get(sequence.attributes.format ?? '');
	if (!format?.attributes.frameDuration) throw new TypeError('FCPXML sequence format must declare a frame duration.');
	const rate = divideRationals(1, xmlTime(format.attributes.frameDuration));
	const origin = xmlTime(sequence.attributes.tcStart ?? '0s');
	const start = multiplyRationals(origin, rate);
	const startFrameCount = roundRational(start.num, start.den, 'point');
	const sampleRate = sequence.attributes.audioRate ? audioRate(sequence.attributes.audioRate) : 48000;
	const media = new Map<string, TimelineInterchangeMedia>();
	const tracks = new Map<string, { id: string; name: string; kind: 'audio' | 'video'; clips: TimelineInterchangeClip[] }>();
	let visited = 0;
	let lastSpineGapEnd: Rational = ZERO;
	const walk = (container: XmlElement, parentSourceStart: Rational, depth: number, inheritedLane: string, parentRanges: FcpxmlImportRanges, ancestorWindows: FcpxmlImportWindows, inheritedAudio: FcpxmlAudioComponentState = null): void => {
		if (depth > TIMELINE_INTERCHANGE_MAXIMUM_DEPTH) throw new RangeError('FCPXML nesting depth limit exceeded.');
		let cursor = parentSourceStart;
		for (const node of container.children) {
			if (++visited > TIMELINE_INTERCHANGE_MAXIMUM_ITEMS) throw new RangeError('FCPXML item limit exceeded.');
			if (node.name === 'spine') {
				const start = addRationals(parentRanges.video.start, subtractRationals(xmlTime(node.attributes.offset ?? '0s'), parentSourceStart));
				walk(node, ZERO, depth + 1, node.attributes.lane ?? inheritedLane, { audio: { start }, video: { start } },
					fcpxmlChildWindows(ancestorWindows, parentRanges, !node.attributes.lane || node.attributes.lane === '0'),
					!node.attributes.lane || node.attributes.lane === '0' ? inheritedAudio : null);
				continue;
			}
			if (!TIMED_ELEMENTS.has(node.name)) continue;
			const ownAudio = fcpxmlAudioComponentState(node);
			const audioState = ownAudio ?? (!node.attributes.lane || node.attributes.lane === '0' ? inheritedAudio : null);
			if (ownAudio === 'omitted') issues.push(timelineImportIssue('fcpxml', 'audio-components-omitted', 'FCPXML audio component channel mixes, ranges and processing are unsupported; their audio is omitted.'));
			const offset = node.attributes.offset ? xmlTime(node.attributes.offset) : cursor;
			const asset = resources.get(node.attributes.ref ?? '');
			const implicitDuration = node.name === 'asset-clip' ? asset?.attributes.duration : undefined;
			const duration = node.attributes.duration ? xmlTime(node.attributes.duration) : implicitDuration ? xmlTime(implicitDuration) : parentRanges.video.duration ?? ZERO;
			if (duration.num <= 0) throw new RangeError('FCPXML timeline items require positive durations.');
			const timelineStart = addRationals(parentRanges.video.start, subtractRationals(offset, parentSourceStart));
			const sourceStart = xmlTime(node.attributes.start ?? (['asset-clip', 'video', 'audio'].includes(node.name) ? asset?.attributes.start : undefined) ?? '0s');
			const audioSourceStart = node.attributes.audioStart ? xmlTime(node.attributes.audioStart) : sourceStart;
			const ranges = { video: { start: timelineStart, duration }, audio: { start: addRationals(timelineStart, subtractRationals(audioSourceStart, sourceStart)),
				duration: node.attributes.audioDuration ? xmlTime(node.attributes.audioDuration) : duration } };
			if (ranges.audio.duration.num <= 0) throw new RangeError('FCPXML audio requires a positive duration.');
			const lane = node.attributes.lane ?? inheritedLane;
			const windows = fcpxmlChildWindows(ancestorWindows, parentRanges, !node.attributes.lane || node.attributes.lane === '0');
			if (!node.attributes.lane || node.attributes.lane === '0') cursor = addRationals(offset, duration);
			if (depth === 0 && node.name === 'gap') lastSpineGapEnd = laterTime(lastSpineGapEnd, addRationals(timelineStart, duration));
			if (node.attributes.enabled === '0') {
				issues.push(timelineImportIssue('fcpxml', 'disabled-clip-omitted', 'A disabled FCPXML item is omitted; its duration remains a gap.'));
				continue;
			}
			if (node.name === 'asset-clip' || node.name === 'audio' || node.name === 'video') {
				if (!asset || asset.name !== 'asset') throw new ReferenceError('FCPXML clip references a missing asset resource.');
				const kinds: ('audio' | 'video')[] = [];
				const enabled = node.attributes.srcEnable ?? 'all';
				if (node.name !== 'audio' && enabled !== 'audio' && asset.attributes.hasVideo !== '0' && (asset.attributes.hasVideo === '1' || node.name === 'video')) kinds.push('video');
				if (node.name !== 'video' && enabled !== 'video' && asset.attributes.hasAudio !== '0' && (asset.attributes.hasAudio === '1' || node.name === 'audio')) kinds.push('audio');
				if (!kinds.length) kinds.push(Number(lane) < 0 ? 'audio' : 'video');
				const assetStart = xmlTime(asset.attributes.start ?? '0s');
				for (const kind of kinds) {
					if (kind === 'audio' && audioState === 'omitted') continue;
					const relativeSourceStart = subtractRationals(kind === 'audio' ? audioSourceStart : sourceStart, assetStart);
					const visible = fcpxmlVisibleMediaRange(ranges[kind].start, ranges[kind].duration, relativeSourceStart, windows[kind]);
					if (!visible) continue;
					const mediaId = `${kind}:${node.attributes.ref}`;
					if (!media.has(mediaId)) {
						const sourceFormat = resources.get(asset.attributes.format ?? '');
						const path = childElements(asset, 'media-rep').find(rep => rep.attributes.kind === 'original-media')?.attributes.src
							?? childElement(asset, 'media-rep')?.attributes.src ?? asset.attributes.src ?? '';
						media.set(mediaId, { id: mediaId, path, name: timelineInterchangeMediaName(path, asset.attributes.name ?? ''), kind,
							aliases: asset.attributes.name ? [asset.attributes.name] : [],
							...(sourceFormat?.attributes.frameDuration ? { rate: divideRationals(1, xmlTime(sourceFormat.attributes.frameDuration)) } : kind === 'video' ? { rate } : {}),
							...(asset.attributes.duration ? { duration: xmlTime(asset.attributes.duration) } : {}),
							...(sourceFormat?.attributes.width ? { width: Number(sourceFormat.attributes.width) } : {}),
							...(sourceFormat?.attributes.height ? { height: Number(sourceFormat.attributes.height) } : {}) });
					}
					const trackKey = `${kind}:${lane}`;
					let track = tracks.get(trackKey);
					if (!track) { track = { id: trackKey, name: `${kind === 'video' ? 'Video' : 'Audio'} ${lane}`, kind, clips: [] }; tracks.set(trackKey, track); }
					track.clips.push({ id: `clip-${visited}-${kind}`, name: node.attributes.name ?? asset.attributes.name ?? '', mediaId, ...visible,
						...(kind === 'audio' && audioState === 'muted' ? { muted: true } : {}) });
				}
			} else if (!['clip', 'sync-clip', 'gap'].includes(node.name)) {
				issues.push(timelineImportIssue('fcpxml', 'item-omitted', `FCPXML ${node.name} is omitted; its duration remains a gap.`));
			}
			for (const child of node.children) {
				if (child.name === 'note' || child.name === 'keyword') {
					issues.push(timelineImportIssue('fcpxml', `${child.name}-omitted`, `An FCPXML clip ${child.name} was omitted.`));
				} else if (['timeMap', 'marker', 'chapter-marker', 'fadeIn', 'fadeOut'].includes(child.name) || child.name.startsWith('adjust-') || child.name.startsWith('filter-')) {
					issues.push(timelineImportIssue('fcpxml', child.name === 'timeMap' ? 'time-map-omitted' : 'effect-omitted', `FCPXML ${child.name} is omitted; clips use unity playback and default presentation.`));
				}
			}
			walk(node, sourceStart, depth + 1, lane, ranges, windows, audioState);
		}
	};
	const spine = childElement(sequence, 'spine');
	if (!spine) throw new TypeError('FCPXML sequence has no spine.');
	const sequenceWindow = { start: ZERO, ...(sequence.attributes.duration ? { end: xmlTime(sequence.attributes.duration) } : {}) };
	walk(spine, origin, 0, '0', { audio: { start: ZERO }, video: { start: ZERO } }, { audio: sequenceWindow, video: sequenceWindow });
	const sequenceEnd = sequenceWindow.end ?? lastSpineGapEnd;
	if (sequenceEnd.num > 0) {
		let retainedEnd = ZERO as Rational;
		for (const track of tracks.values()) for (const clip of track.clips) retainedEnd = laterTime(retainedEnd, addRationals(clip.start, clip.duration));
		if (compareRationals(sequenceEnd, retainedEnd) > 0) issues.push(timelineImportIssue('fcpxml', 'sequence-tail-omitted',
			'FCPXML trailing timeline space after the last retained clip was omitted.', 'omitted', { sequenceEnd, retainedEnd }));
	}
	return { format: 'fcpxml', title: project?.attributes.name ?? 'FCPXML timeline', sampleRate, rate,
		dropFrame: sequence.attributes.tcFormat === 'DF', startFrameCount,
		tracks: nativeInterchangePictureOrder([...tracks.values()], (a, b) => Number(b.id.split(':')[1]) - Number(a.id.split(':')[1])) as TimelineInterchangeTrack[], media: [...media.values()], issues };
}

function laterTime(first: Rational, second: Rational): Rational { return compareRationals(first, second) >= 0 ? first : second; }

function xmlTime(value: string): Rational {
	const match = value.match(/^(-?\d+)(?:\/(\d+))?s$/u);
	if (!match) throw new TypeError('FCPXML time must be rational seconds.');
	return normalizeRational({ num: Number(match[1]), den: Number(match[2] ?? 1) });
}
function audioRate(value: string): number {
	const rate = Number(value.endsWith('k') ? Number(value.slice(0, -1)) * 1000 : value);
	if (!Number.isSafeInteger(rate) || rate < 1) throw new RangeError('FCPXML audio rate must be positive.');
	return rate;
}
function descendants(element: XmlElement, name: string): XmlElement[] {
	const found: XmlElement[] = [];
	const visit = (node: XmlElement) => { if (node.name === name) found.push(node); for (const child of node.children) visit(child); };
	visit(element);
	return found;
}
