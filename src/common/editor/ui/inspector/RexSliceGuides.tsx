/* SPDX-License-Identifier: AGPL-3.0-only */

import { useMemo } from 'react';
import { formatPresentationMessage } from '../../../i18n/presentation-message.ts';
import type { ClipSourceTimingProject } from '../../clip-source-timing.ts';
import type { SourceWaveformClip, SourceWaveformSource } from './ClipSourceWaveforms.tsx';
import { projectRexSliceGuides } from './rex-slice-guide-projection.ts';

interface Props {
	readonly project: ClipSourceTimingProject;
	readonly clip: SourceWaveformClip;
	readonly source: SourceWaveformSource;
	readonly startFrame: number;
	readonly endFrame: number;
	readonly width: number;
	readonly copy: Readonly<Record<string, string>>;
}

export default function RexSliceGuides({ project, clip, source, startFrame, endFrame, width, copy }: Props) {
	const guides = useMemo(() => projectRexSliceGuides(project, clip, source, { startFrame, endFrame, width }),
		[project, clip, source, startFrame, endFrame, width]);
	return guides.map(guide => <span key={guide.displayFrame} role="img" className="audio-editor-source-rex-slice"
		aria-label={formatPresentationMessage(copy, { key: 'rexSliceLabel', parameters: { number: guide.number }, fallback: 'Slice {number}' })}
		style={{ left: Math.min(Math.max(0, width - 1), (guide.displayFrame - startFrame) / (endFrame - startFrame) * width) }} />);
}
