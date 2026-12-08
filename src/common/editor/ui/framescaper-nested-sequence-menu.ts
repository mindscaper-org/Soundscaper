/* SPDX-License-Identifier: AGPL-3.0-only */

import { isFramescaperSequenceProjectSchema } from '../project-schema-version.ts';
import { sequenceFrameAtSample } from '../sequence-frame-navigation.ts';
import type { SequenceRationalRate, SequenceTimecode } from '../sequence-timecode.ts';
import { formatLocalizedTemplate } from './localization-template.ts';

type DataRecord = Readonly<Record<string, unknown>>;

interface SharedSequence extends DataRecord {
	readonly id: string;
	readonly name: string;
	readonly rate: SequenceRationalRate;
	readonly dropFrame: boolean;
	readonly startTimecode: SequenceTimecode;
}

interface NestedSequenceValue extends DataRecord {
	readonly id: string;
	readonly sequenceId: string;
	readonly sourceSequenceId: string;
	readonly sequenceStartFrame: number;
	readonly sequenceFrameCount: number;
	readonly sourceInFrame: number;
	readonly sourceFrameCount: number;
}

export interface NestedSequenceOccurrence {
	readonly id: string;
	readonly parent: SharedSequence;
	readonly source: SharedSequence;
	readonly start: number;
	readonly length: number;
}

export type NestedSequenceOperation = 'add' | 'update' | 'remove' | 'delete';

export type FramescaperNestedSequenceMenuCommand =
	| Readonly<{ readonly type: 'sequence/create'; readonly sequence: DataRecord }>
	| Readonly<{ readonly type: 'sequence/delete'; readonly sequenceId: string }>
	| Readonly<{ readonly type: 'subsequence/add'; readonly subsequence: NestedSequenceValue }>
	| Readonly<{
		readonly type: 'subsequence/update';
		readonly subsequenceId: string;
		readonly changes: Readonly<{ readonly sequenceStartFrame: number }>;
	}>
	| Readonly<{ readonly type: 'subsequence/remove'; readonly subsequenceId: string }>;

export interface FramescaperNestedSequenceMenuCopy {
	readonly nestedSequences: string;
	readonly createSequence: string;
	readonly addNestedSequence: string;
	readonly updateNestedSequence: string;
	readonly removeNestedSequence: string;
	readonly deleteSequence: string;
	readonly sharedSequenceDefaultName: string;
}

export interface FramescaperNestedSequenceMenuActions {
	execute(command: Extract<FramescaperNestedSequenceMenuCommand, { type: 'sequence/create' }>): unknown;
	open(operation: NestedSequenceOperation): void;
}

export const NESTED_SEQUENCE_OPERATION_COPY = Object.freeze({
	add: 'addNestedSequence', update: 'updateNestedSequence',
	remove: 'removeNestedSequence', delete: 'deleteSequence',
} as const);

export interface NestedSequenceOptions {
	readonly primary: SharedSequence;
	readonly sources: readonly SharedSequence[];
	readonly occurrences: readonly NestedSequenceOccurrence[];
	readonly deletable: readonly SharedSequence[];
	readonly sequenceIds: ReadonlySet<string>;
	readonly sampleRate: number;
}

export function readFramescaperNestedSequenceOptions(value: unknown): NestedSequenceOptions | null {
	const project = record(value);
	if (!project || !isFramescaperSequenceProjectSchema(project)) return null;
	const sequences = records(project.sequences).map(sharedSequence).filter((value) => value !== null);
	const byId = new Map(sequences.map((sequence) => [sequence.id, sequence]));
	const primary = byId.get(String(project.primarySequenceId));
	const sampleRate = safeInteger(project.sampleRate, 1);
	if (!primary || sampleRate === null) return null;
	const placements = records(project.subsequences);
	const occurrences = placements.flatMap((placement): NestedSequenceOccurrence[] => {
		const id = string(placement.id);
		const parent = byId.get(String(placement.sequenceId));
		const source = byId.get(String(placement.sourceSequenceId));
		const start = safeInteger(placement.sequenceStartFrame, 0);
		const length = safeInteger(placement.sequenceFrameCount, 1);
		return id && parent && source && start !== null && length !== null
			? [{ id, parent, source, start, length }] : [];
	});
	const incoming = new Map<string, string[]>();
	const referenced = new Set<string>();
	for (const { parent, source } of occurrences) {
		const parents = incoming.get(source.id) ?? [];
		parents.push(parent.id);
		incoming.set(source.id, parents);
		referenced.add(parent.id);
		referenced.add(source.id);
	}
	for (const field of ['clips', 'timelineAnnotations', 'takeGroups', 'multicameraGroups', 'videoCaptionTracks', 'videoAdjustmentLayers']) {
		for (const item of records(project[field])) referenced.add(String(item.sequenceId));
	}
	for (const item of records(record(project.projectBin)?.clips)) referenced.add(String(item.sequenceId));

	// An ancestor of the programme cannot be placed inside it.
	const ancestors = new Set([primary.id]);
	for (const id of ancestors) for (const parent of incoming.get(id) ?? []) ancestors.add(parent);
	return {
		primary, sampleRate, occurrences, sequenceIds: new Set(byId.keys()),
		sources: sequences.filter(({ id }) => !ancestors.has(id)),
		deletable: sequences.filter(({ id, trackIds, trackNodes }) => (
			id !== primary.id && !referenced.has(id) && emptyArray(trackIds) && emptyArray(trackNodes)
		)),
	};
}

export function createFramescaperNestedSequenceMenuItems(
	input: Readonly<{ productId: string; project: unknown; editingBlocked: boolean; copy: FramescaperNestedSequenceMenuCopy }>,
	actions: FramescaperNestedSequenceMenuActions,
) {
	if (input.productId !== 'framescaper') return null;
	const options = readFramescaperNestedSequenceOptions(input.project);
	const available = {
		add: Boolean(options?.sources.length), update: Boolean(options?.occurrences.length),
		remove: Boolean(options?.occurrences.length), delete: Boolean(options?.deletable.length),
	};
	const items = Object.freeze([
		menuItem('create', input.copy.createSequence, input.editingBlocked || !options, () => {
			if (options) return actions.execute(createSharedSequence(options, input.copy.sharedSequenceDefaultName));
		}),
		...Object.entries(NESTED_SEQUENCE_OPERATION_COPY).map(([key, copyKey]) => {
			const operation = key as NestedSequenceOperation;
			return menuItem(operation, input.copy[copyKey], input.editingBlocked || !available[operation],
				() => actions.open(operation));
		}),
	]);
	return Object.freeze({
		id: 'nested-sequences', label: input.copy.nestedSequences,
		disabled: items.every(({ disabled }) => disabled),
		items,
	});
}

function menuItem(operation: 'create' | NestedSequenceOperation, label: string, disabled: boolean, activate: () => unknown) {
	return Object.freeze({
		id: `nested-sequence-${operation}`, label, disabled,
		onClick: () => disabled ? undefined : activate(),
	});
}

function createSharedSequence(options: NestedSequenceOptions, nameTemplate: string) {
	const { primary, sequenceIds } = options;
	let suffix = 1;
	while (sequenceIds.has(`shared-sequence-${suffix}`)) suffix += 1;
	return Object.freeze({
		type: 'sequence/create' as const,
		sequence: Object.freeze({
			id: `shared-sequence-${suffix}`,
			name: formatLocalizedTemplate(nameTemplate, { number: suffix }),
			rate: Object.freeze(primary.rate),
			dropFrame: primary.dropFrame,
			startTimecode: Object.freeze(primary.startTimecode),
			trackIds: Object.freeze([]),
			trackNodes: Object.freeze([]),
		}),
	});
}

export function nestedSequenceFrameAtPlayhead(options: NestedSequenceOptions, sample: number): number {
	return sequenceFrameAtSample(sample, options.primary.rate, options.sampleRate);
}

export function createNestedSequenceEdit(
	options: NestedSequenceOptions,
	operation: NestedSequenceOperation,
	targetId: string,
	startText: string,
	durationText: string,
): Readonly<{ command: FramescaperNestedSequenceMenuCommand; alignedDuration?: number }> | null {
	if (operation === 'delete') {
		return options.deletable.some(({ id }) => id === targetId)
			? { command: { type: 'sequence/delete', sequenceId: targetId } } : null;
	}
	if (operation === 'add') {
		return createNestedPlacement(options, targetId, parseFrame(startText, 0), parseFrame(durationText, 1));
	}
	const occurrence = options.occurrences.find(({ id }) => id === targetId);
	if (!occurrence) return null;
	if (operation === 'remove') return { command: { type: 'subsequence/remove', subsequenceId: occurrence.id } };
	const start = parseFrame(startText, 0);
	return start === null || start === occurrence.start || !Number.isSafeInteger(start + occurrence.length) ? null
		: { command: { type: 'subsequence/update', subsequenceId: occurrence.id, changes: { sequenceStartFrame: start } } };
}

function createNestedPlacement(options: NestedSequenceOptions, sourceId: string, start: number | null, duration: number | null) {
	const source = options.sources.find(({ id }) => id === sourceId);
	if (!source || start === null || duration === null) return null;
	const parent = options.primary;
	const counts = alignedFrameCounts(parent.rate, source.rate, duration);
	if (!counts || !Number.isSafeInteger(start + counts.parent)) return null;
	const ids = new Set(options.occurrences.map(({ id }) => id));
	const prefix = `nested-${parent.id}-${sourceId}-`;
	let suffix = 1;
	while (ids.has(prefix + String(suffix))) suffix += 1;
	const command: FramescaperNestedSequenceMenuCommand = {
		type: 'subsequence/add',
		subsequence: {
			id: prefix + String(suffix), sequenceId: parent.id, sourceSequenceId: sourceId,
			sequenceStartFrame: start, sequenceFrameCount: counts.parent,
			sourceInFrame: 0, sourceFrameCount: counts.source,
		},
	};
	return { command, alignedDuration: counts.parent };
}

function alignedFrameCounts(parent: SequenceRationalRate, source: SequenceRationalRate, duration: number) {
	const parentUnit = BigInt(parent.num) * BigInt(source.den);
	const sourceUnit = BigInt(source.num) * BigInt(parent.den);
	const divisor = greatestCommonDivisor(parentUnit, sourceUnit);
	const baseParent = parentUnit / divisor;
	const baseSource = sourceUnit / divisor;
	const nearest = (2n * BigInt(duration) + baseParent) / (2n * baseParent);
	const scale = nearest > 0n ? nearest : 1n;
	const parentFrames = baseParent * scale;
	const sourceFrames = baseSource * scale;
	if (parentFrames > BigInt(Number.MAX_SAFE_INTEGER) || sourceFrames > BigInt(Number.MAX_SAFE_INTEGER)) return null;
	return { parent: Number(parentFrames), source: Number(sourceFrames) };
}

function greatestCommonDivisor(left: bigint, right: bigint): bigint {
	let a = left;
	let b = right;
	while (b !== 0n) [a, b] = [b, a % b];
	return a;
}

function sharedSequence(value: DataRecord): SharedSequence | null {
	const id = string(value.id);
	const name = string(value.name);
	const frameRate = rate(value.rate);
	const startTimecode = timecode(value.startTimecode);
	return id && name && frameRate && typeof value.dropFrame === 'boolean' && startTimecode
		? { ...value, id, name, rate: frameRate, startTimecode, dropFrame: value.dropFrame } : null;
}

function parseFrame(value: string, minimum: number): number | null {
	return /^\d{1,16}$/u.test(value.trim()) ? safeInteger(Number(value), minimum) : null;
}

function rate(value: unknown): Readonly<{ readonly num: number; readonly den: number }> | null {
	const candidate = record(value);
	const num = safeInteger(candidate?.num, 1);
	const den = safeInteger(candidate?.den, 1);
	return num === null || den === null ? null : { num, den };
}

function timecode(value: unknown): Readonly<{
	readonly negative: boolean;
	readonly hours: number;
	readonly minutes: number;
	readonly seconds: number;
	readonly frames: number;
}> | null {
	const candidate = record(value);
	if (!candidate || typeof candidate.negative !== 'boolean') return null;
	const hours = safeInteger(candidate.hours, 0);
	const minutes = safeInteger(candidate.minutes, 0);
	const seconds = safeInteger(candidate.seconds, 0);
	const frames = safeInteger(candidate.frames, 0);
	return hours === null || minutes === null || seconds === null || frames === null
		? null
		: { negative: candidate.negative, hours, minutes, seconds, frames };
}

function emptyArray(value: unknown): boolean {
	return Array.isArray(value) && value.length === 0;
}

function string(value: unknown): string | null {
	return typeof value === 'string' && value.length > 0 ? value : null;
}

function safeInteger(value: unknown, minimum: number): number | null {
	return Number.isSafeInteger(value) && Number(value) >= minimum ? Number(value) : null;
}

function record(value: unknown): DataRecord | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as DataRecord : null;
}

function records(value: unknown): readonly DataRecord[] {
	return Array.isArray(value) ? value.map(record).filter((item): item is DataRecord => item !== null) : [];
}
