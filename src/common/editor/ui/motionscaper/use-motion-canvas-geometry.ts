/* SPDX-License-Identifier: AGPL-3.0-only */
import { useEffect, useMemo, useRef, useState } from 'react';
import { motionscaperCanvasScene, type MotionCanvasScene } from '../../../../motionscaper/editor-canvas-transform.ts';
import type { MotionscaperProject } from '../../../../motionscaper/editor-project-types.ts';
import { loadMotionscaperAssetBytes, type MotionAssetReader } from '../../../../motionscaper/editor-render-resources.ts';
import { createMotionExpressionAudioPreparation, motionProjectUsesAudioAmplitude, type MotionExpressionAudioPreparation } from '../../motion-expression-audio-preparation.ts';
import type { MotionPreparedExpressionAudio } from '../../motion-expression-audio-capability.ts';
import { createMotionMediaProvider } from '../../motion-media-provider.ts';
import type { Rational } from '../../timeline-time.ts';

interface GeometryRequest { readonly project: MotionscaperProject; readonly compositionId: string; readonly frame: Rational }
interface GeometryModel { readonly scene: MotionCanvasScene | null; readonly error: string | null; readonly preparedAudio?: MotionPreparedExpressionAudio }
const pending: GeometryModel = { scene: null, error: null };
const failure = (error: unknown): GeometryModel => ({ scene: null, error: error instanceof Error ? error.message : String(error) });

export function useMotionCanvasGeometry(request: GeometryRequest, store: MotionAssetReader): GeometryModel {
	const { project } = request;
	const authority = useMemo(() => ({ project, store }), [project, store]);
	const needsAudio = useMemo(() => motionProjectUsesAudioAmplitude(project), [project]);
	const synchronous = useMemo(() => {
		if (needsAudio) return null;
		try { return { scene: motionscaperCanvasScene(request), error: null }; } catch (error) { return failure(error); }
	}, [needsAudio, request]);
	const [completed, setCompleted] = useState<Readonly<{ request: GeometryRequest; authority: typeof authority; model: GeometryModel }> | null>(null);
	const submit = useRef<((next: GeometryRequest) => void) | null>(null);
	useEffect(() => {
		if (!needsAudio) return;
		const provider = createMotionMediaProvider({ loadAsset: (asset, signal) => loadMotionscaperAssetBytes(asset, authority.store, signal) });
		let preparation: MotionExpressionAudioPreparation | undefined;
		let active: AbortController | null = null;
		let queued: GeometryRequest | null = null;
		const drain = async () => {
			if (active) return;
			while (queued) {
				const next = queued; queued = null;
				const cancellation = new AbortController(); active = cancellation;
				let model: GeometryModel;
				try {
					preparation ??= createMotionExpressionAudioPreparation({ project: authority.project, provider });
					model = await preparation.evaluate(expression => ({
						scene: motionscaperCanvasScene({ ...next, expression }), error: null, preparedAudio: expression.preparedAudio,
					}), cancellation.signal);
				} catch (error) { model = failure(error); }
				if (!cancellation.signal.aborted) setCompleted({ request: next, authority, model });
				active = null;
			}
		};
		submit.current = next => {
			queued = next;
			active?.abort();
			void drain();
		};
		return () => {
			submit.current = null;
			queued = null;
			active?.abort();
			preparation?.dispose();
			provider.dispose();
		};
	}, [authority, needsAudio]);
	useEffect(() => { submit.current?.(request); }, [authority, request]);
	return synchronous ?? (completed?.request === request && completed.authority === authority ? completed.model : pending);
}
