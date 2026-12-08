/* SPDX-License-Identifier: AGPL-3.0-only */

import type { Rational, HoldTempoMap } from './timeline-time.ts';
import type { DeliveryReportItem } from './delivery-report.ts';
import type { MidiClipData } from './midi-model.ts';
import type { InterchangeMidiTempo } from './interchange-midi-clock.ts';
import type { InterchangeAutomationPoint } from './interchange-automation.ts';

export interface TimelineInterchangeAutomation {
	readonly parameter: 'gain' | 'pan' | 'mute' | Readonly<{ effectId: string; parameterId: string; elementId?: string }> | Readonly<{ sendId: string }>;
	readonly unit?: 'linear' | 'decibel' | 'normalized';
	readonly points: readonly InterchangeAutomationPoint[];
}
export interface TimelineInterchangeStrip {
	readonly opaqueExtensions?: Readonly<Record<string, unknown>>;
	readonly gain?: number;
	readonly pan?: number;
	readonly mute?: boolean;
	readonly solo?: boolean;
	readonly effects?: readonly Readonly<Record<string, unknown>>[];
	readonly automation?: readonly TimelineInterchangeAutomation[];
	readonly output?: string | null;
	readonly sends?: readonly Readonly<{ id: string; target: string; level: number; enabled: boolean; position: 'pre-fader' | 'post-fader' }>[];
}

export type TimelineInterchangeFormat = 'edl' | 'otio' | 'fcpxml' | 'omf' | 'aaf' | 'adl' | 'ardour' | 'soundcraft' | 'protools' | 'hindenburg' | 'reaper';
export interface TimelineInterchangeClip {
	readonly id: string;
	readonly name: string;
	readonly mediaId: string;
	/** Exact seconds, relative to sequence origin. */
	readonly start: Rational;
	readonly duration: Rational;
	readonly sourceStart: Rational;
	readonly gain?: number;
	readonly muted?: boolean;
	readonly fadeIn?: Rational;
	readonly fadeOut?: Rational;
	/** Inline notes use the document sample rate and source-local coordinates. */
	readonly midi?: MidiClipData;
	/** A containing session owns this beat clock; ordinary SMF references use their file clock. */
	readonly midiFileTiming?: Readonly<{ sourceBeat: number; tempos: readonly InterchangeMidiTempo[] }>;
	/** Clip-relative document sample frames, evaluated linearly. */
	readonly envelope?: readonly Readonly<{ frame: number; value: number }>[];
}
export interface TimelineInterchangeTrack extends TimelineInterchangeStrip {
	readonly id: string;
	readonly name: string;
	readonly kind: 'audio' | 'video';
	readonly clips: readonly TimelineInterchangeClip[];
	readonly hidden?: boolean;
	readonly mute?: boolean;
	readonly solo?: boolean;
	readonly gain?: number;
	readonly pan?: number;
	readonly midi?: true;
	readonly color?: string;
	readonly folderId?: string;
}
export interface TimelineInterchangeMedia {
	readonly id: string;
	readonly path: string;
	readonly name: string;
	readonly kind: 'audio' | 'video';
	readonly rate?: Rational;
	readonly duration?: Rational;
	readonly width?: number;
	readonly height?: number;
	readonly blob?: Blob;
	/** Original filenames retained when the interchange URL is a managed key. */
	readonly aliases?: readonly string[];
	/** Zero-based source channels materialized into a derived PCM source. */
	readonly channelIndices?: readonly number[];
	/** An SMF companion or an inline MIDI source, represented by an audio carrier. */
	readonly midi?: true;
}
export interface TimelineInterchangeDocument {
	readonly format: TimelineInterchangeFormat;
	readonly title: string;
	readonly sampleRate: number;
	readonly rate: Rational;
	readonly dropFrame: boolean;
	readonly startFrameCount: number;
	readonly tracks: readonly TimelineInterchangeTrack[];
	readonly media: readonly TimelineInterchangeMedia[];
	readonly issues: readonly DeliveryReportItem[];
	readonly buses?: readonly (TimelineInterchangeStrip & Readonly<{ id: string; name: string; channelCount?: number }>)[];
	readonly master?: TimelineInterchangeStrip;
	readonly folders?: readonly Readonly<{ id: string; name: string; parentFolderId: string | null; mute: boolean; solo: boolean }>[];
	readonly markers?: readonly Readonly<{ frame: number; endFrame?: number; name: string }>[];
	readonly tempoMap?: HoldTempoMap;
	readonly signatureMap?: Readonly<{ events: readonly Readonly<{ id: string; bar: number; numerator: number; denominator: number }>[] }>;
	/** Whole standard MIDI files, co-timed with sequence origin (AAF AS-01 §9.2). */
	readonly midiAttachments?: readonly Readonly<{ trackId: string; mediaId: string; name: string }>[];
}

export function timelineImportIssue(format: TimelineInterchangeFormat, code: string, message: string,
	disposition: DeliveryReportItem['disposition'] = 'omitted', data: Readonly<Record<string, unknown>> = {}): DeliveryReportItem {
	return { code: `${format}.${code}`, disposition, severity: disposition === 'preserved' ? 'info' : 'warning', scope: {}, data, message };
}

export const TIMELINE_INTERCHANGE_MAXIMUM_BYTES = 64 * 1024 * 1024;
export const TIMELINE_INTERCHANGE_MAXIMUM_ITEMS = 100000;
export const TIMELINE_INTERCHANGE_MAXIMUM_DEPTH = 64;

/** Decode only a basename; original URLs remain opaque media references. */
export function timelineInterchangeMediaName(path: string, fallback = ''): string {
	const name = path.split(/[\\/]/u).at(-1)?.split(/[?#]/u)[0] || fallback;
	try { return decodeURIComponent(name); } catch { return name; }
}
