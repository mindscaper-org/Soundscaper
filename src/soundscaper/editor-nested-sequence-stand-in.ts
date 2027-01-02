/* SPDX-License-Identifier: AGPL-3.0-only */

import type * as Menu from '../common/editor/ui/framescaper-nested-sequence-menu.ts';
import type { framescaperProgrammeMedia as readProgrammeMedia } from '../common/editor/ui/framescaper-programme-media.ts';
import type * as Lane from '../common/editor/ui/timeline/FramescaperNestedSequenceLane.tsx';

export type FramescaperNestedSequenceMenuCommand = Menu.FramescaperNestedSequenceMenuCommand;
export type NestedSequenceOccurrence = Menu.NestedSequenceOccurrence;
export type NestedSequenceOperation = Menu.NestedSequenceOperation;
export type NestedSequenceOptions = Menu.NestedSequenceOptions;

export const NESTED_SEQUENCE_OPERATION_COPY: typeof Menu.NESTED_SEQUENCE_OPERATION_COPY = Object.freeze({
	add: 'addNestedSequence', update: 'updateNestedSequence',
	remove: 'removeNestedSequence', delete: 'deleteSequence',
});

export const createFramescaperNestedSequenceMenuItems: typeof Menu.createFramescaperNestedSequenceMenuItems = () => null;
export const readFramescaperNestedSequenceOptions: typeof Menu.readFramescaperNestedSequenceOptions = () => null;
export const createNestedSequenceEdit: typeof Menu.createNestedSequenceEdit = () => null;
export const layoutPrimaryNestedSequenceLane: typeof Lane.layoutPrimaryNestedSequenceLane = () => null;
export const framescaperProgrammeMedia: typeof readProgrammeMedia = (project) => project;
export const nestedSequenceFrameAtPlayhead: typeof Menu.nestedSequenceFrameAtPlayhead = () => {
	throw new Error('Nested sequences require Framescaper.');
};

export default function SoundscaperNestedSequenceLane(_props: Parameters<typeof Lane.default>[0]) {
	return null;
}
