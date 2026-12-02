/* SPDX-License-Identifier: AGPL-3.0-only */

import type { TaskProgressViewModel } from '../task-progress-ui-model.ts';

export default function EditorTaskProgressBar({
	progress,
	onCancel,
	cancelLabel,
}: Readonly<{
	progress: TaskProgressViewModel;
	onCancel?: () => void;
	cancelLabel: string;
}>) {
	const determinate = progress.value != null;
	const width = Math.max(0, Math.min(1, Number(progress.value) || 0)) * 100;
	const percentage = width === 100 ? 100 : Math.min(99, Math.round(width));
	const label = progress.label;

	return <>
		{progress.detail && <p className="kw-audio-editor__task-progress-detail" role="status">{progress.detail}</p>}
		<div
			className="kw-audio-editor__task-progress"
			data-editor-task-progress={progress.kind}
			data-indeterminate={determinate ? undefined : ''}
		>
			<div
				className="kw-audio-editor__task-progress-track"
				role="progressbar"
				aria-label={label}
				aria-valuemin={determinate ? 0 : undefined}
				aria-valuemax={determinate ? 100 : undefined}
				aria-valuenow={determinate ? percentage : undefined}
			>
				<span
					className="kw-audio-editor__task-progress-fill"
					style={determinate ? { width: `${width}%` } : undefined}
				/>
			</div>
			{determinate && <span className="kw-audio-editor__task-progress-percent" aria-hidden="true">{percentage}%</span>}
			{progress.cancellable && onCancel && (
				<button type="button" className="kw-audio-editor__task-progress-cancel" onClick={onCancel}>{cancelLabel}</button>
			)}
		</div>
	</>;
}
