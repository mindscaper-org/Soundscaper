/* SPDX-License-Identifier: AGPL-3.0-only */

import { Suspense, useId, useMemo, useState, type CSSProperties } from 'react';
import { DialogHeader } from '@soundscaper/design-system/DialogHeader';
import { Button } from '@soundscaper/design-system/Button';
import { EditorInput } from '../EditorNativeControls.tsx';
import { lazyEditorModule } from '../../../offline/lazy-module.tsx';
import type { MotionscaperDocumentSnapshot } from '../../../../motionscaper/editor-document-session.ts';
import type { MotionscaperProjectCommand } from '../../../../motionscaper/editor-project-commands.ts';
import type { MotionAssetReader } from '../../../../motionscaper/editor-render-resources.ts';
import { motionStartingComposition } from './motion-starting-composition.ts';
import './motionscaper-workspace.css';

const MotionCanvas = lazyEditorModule(() => import('./MotionCanvasDialog.tsx'));
const noHistory = async () => undefined;

export interface MotionWorkspaceAccess {
	readonly store: MotionAssetReader;
	edit(commands: readonly MotionscaperProjectCommand[]): Promise<void>;
}

export default function MotionscaperWorkspace({ copy, document, access }: {
	readonly copy: Readonly<Record<string, string>>;
	readonly document: MotionscaperDocumentSnapshot;
	readonly access: MotionWorkspaceAccess | null;
}) {
	const titleId = useId();
	const project = document.project;
	const composition = project?.compositions.find(item => item.id === project.primaryCompositionId);
	const settings = composition ?? motionStartingComposition(copy.motionscaperUntitled!);
	const layers = composition?.layers ?? [];
	const [selectedId, setSelectedId] = useState('');
	const [position, setPosition] = useState(0);
	const frameNumber = Math.min(position, settings.durationFrames - 1);
	const frame = useMemo(() => ({ num: frameNumber, den: 1 }), [frameNumber]);
	const selected = layers.some(layer => layer.id === selectedId) ? selectedId : '';
	const busy = document.busy || document.nativeSavePending === true;
	const ratio = settings.width / settings.height;
	const emptyStage = <div className="motionscaper-workspace__mat" style={{ aspectRatio: ratio, '--motion-stage-aspect': ratio } as CSSProperties} />;

	return <section className="motionscaper-workspace kw-audio-editor__video-workspace" aria-labelledby={titleId} data-motion-workspace>
		<div className="motionscaper-workspace__top">
			<div className="motionscaper-workspace__panel motionscaper-workspace__project">
				<h2 id={titleId}>{copy.workspaceMotion}</h2>
				<div className="motionscaper-workspace__details">
					<h3 data-motion-project-title>{project?.title ?? copy.motionscaperUntitled}</h3>
					<p data-motion-save-status role="status">{busy ? copy.motionscaperWorking
						: !project || document.dirty ? copy.motionscaperUnsaved : copy.motionscaperSaved}</p>
					<dl>
						<dt>{copy.motionscaperProjectDimensions}</dt><dd>{settings.width} × {settings.height}</dd>
						<dt>{copy.motionscaperFrameRate}</dt><dd>{settings.frameRate.num / settings.frameRate.den}</dd>
						<dt>{copy.motionscaperDuration}</dt><dd>{settings.durationFrames}</dd>
						<dt>{copy.motionscaperLayers}</dt><dd>{layers.length}</dd>
					</dl>
				</div>
			</div>
			<section className="motionscaper-workspace__panel" aria-label={copy.motionscaperCanvas}>
				<DialogHeader os="windows" title={copy.motionscaperCanvas!} />
				<div className="motionscaper-workspace__stage">
					{project && access && layers.length > 0
						? <Suspense fallback={emptyStage}>
							<MotionCanvas project={project} store={access.store} copy={copy} busy={busy} canUndo={false} canRedo={false}
								onEdit={access.edit} onUndo={noHistory} onRedo={noHistory}
								docked={{ frame, selected, onSelect: setSelectedId }} />
						</Suspense>
						: emptyStage}
				</div>
			</section>
		</div>
		<section className="motionscaper-workspace__panel motionscaper-workspace__timeline" aria-label={copy.motionscaperTimeline}>
			<DialogHeader os="windows" title={copy.motionscaperTimeline!} />
			<div className="motionscaper-workspace__ruler">
				<span>{copy.motionscaperFrame} <span className="motionscaper-workspace__frame">{frameNumber}</span></span>
				<EditorInput type="range" aria-label={copy.motionscaperFrame} value={frameNumber} min={0} max={settings.durationFrames - 1} step={1}
					disabled={busy || settings.durationFrames === 1} onChange={event => setPosition(event.currentTarget.valueAsNumber)} />
			</div>
			{layers.length === 0
				? <p className="motionscaper-workspace__empty">{copy.motionscaperNoLayers}</p>
				: <ul className="motionscaper-workspace__layers">
					{layers.map(layer => {
						const first = Math.max(0, layer.inFrame.num / layer.inFrame.den);
						const end = Math.min(settings.durationFrames, layer.outFrame.num / layer.outFrame.den);
						return <li key={layer.id}>
							<Button size="small" className="motionscaper-workspace__layer-name" aria-pressed={selected === layer.id}
								onClick={() => setSelectedId(layer.id)}>{layer.name}</Button>
							<div className="motionscaper-workspace__lane" aria-hidden="true">
								<span className="motionscaper-workspace__clip" data-selected={selected === layer.id}
									style={{ insetInlineStart: `${Math.min(100, first / settings.durationFrames * 100)}%`,
										inlineSize: `${Math.max(0, end - first) / settings.durationFrames * 100}%` }} />
								<span className="motionscaper-workspace__playhead" style={{ insetInlineStart: `${frameNumber / settings.durationFrames * 100}%` }} />
							</div>
						</li>;
					})}
				</ul>}
		</section>
	</section>;
}
