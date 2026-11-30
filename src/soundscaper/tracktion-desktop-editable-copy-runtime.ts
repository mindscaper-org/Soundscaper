/* SPDX-License-Identifier: AGPL-3.0-only */

import type { CrossProductHandoffLaunchIntentV1 } from '../common/cross-product-handoff-intent.ts';
import { createAssistanceTranscriptScapeProjectAssetExtensionV1 } from '../common/editor/assistance/transcript-scape-asset-extension-v1.ts';
import { createAssistanceTtsScriptScapeProjectAssetExtensionV1 } from '../common/editor/assistance/tts-script-scape-asset-extension-v1.ts';
import { deferredArchiveRuntime } from '../common/editor/controller/document/deferred-archive-runtime.ts';
import { composeScapeProjectAssetExtensions } from '../common/editor/scape-project-asset-extension-composition.ts';
import type { CrossProductEditableCopyResult } from '../common/transfer/cross-product-handoff-conversion.ts';
import type { TransferRuntime } from '../common/transfer/transfer-session.ts';

interface CopyBridge {
	convertEditableCopy(intent: CrossProductHandoffLaunchIntentV1): Promise<CrossProductEditableCopyResult>;
}

export function loadDesktopEditableCopyRuntime(): Pick<TransferRuntime, 'exportEditableCopy'> {
	const desktop = (globalThis as typeof globalThis & { soundscaperLinkedMediaDesktop?: CopyBridge }).soundscaperLinkedMediaDesktop;
	if (!desktop || typeof desktop.convertEditableCopy !== 'function') throw new Error('Desktop project conversion is unavailable.');
	return { async exportEditableCopy(_project, store, { intent, signal, maximumBlobBytes, confirmFileSizeWarning }) {
		signal?.throwIfAborted();
		const { project, report } = await desktop.convertEditableCopy(intent);
		signal?.throwIfAborted();
		if (project.id !== intent.destination.projectId || project.schemaFamily !== intent.destination.schemaFamily) {
			throw new Error('The editable copy did not match its destination project.');
		}
		// Soundscaper source media and shared assistance assets are portable Scape bodies.
		const projectAssetExtension = composeScapeProjectAssetExtensions([
			createAssistanceTranscriptScapeProjectAssetExtensionV1(),
			createAssistanceTtsScriptScapeProjectAssetExtensionV1(),
		]);
		const { blob } = await deferredArchiveRuntime.exportScapeProject(project, store, {
			currentProjectSchemaFamily: intent.destination.schemaFamily,
			currentProjectSchemaVersion: intent.destination.schemaVersion,
			projectAssetExtension, signal, maximumBlobBytes, confirmFileSizeWarning,
		});
		return {
			blob, conversionReport: report, projectId: project.id,
			title: typeof project.title === 'string' ? project.title : project.id,
			fileExtension: '.fscape',
		};
	} };
}
