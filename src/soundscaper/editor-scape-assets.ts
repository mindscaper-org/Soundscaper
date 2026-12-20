/* SPDX-License-Identifier: AGPL-3.0-only */

import { createAssistanceTranscriptScapeProjectAssetExtensionV1 } from
	'../common/editor/assistance/transcript-scape-asset-extension-v1.ts';
import { createAssistanceTtsScriptScapeProjectAssetExtensionV1 } from
	'../common/editor/assistance/tts-script-scape-asset-extension-v1.ts';
import { composeScapeProjectAssetExtensions } from
	'../common/editor/scape-project-asset-extension-composition.ts';
import type { ScapeProjectAssetExtension } from '../common/editor/scape-project-asset-extension.ts';
import { createSoundscaperNativePluginStateScapeExtension } from
	'./editor-native-plugin-state-scape.ts';

export function createSoundscaperScapeProjectAssetExtension(): Readonly<ScapeProjectAssetExtension> {
	const extension = composeScapeProjectAssetExtensions([
		createSoundscaperNativePluginStateScapeExtension(),
		createAssistanceTranscriptScapeProjectAssetExtensionV1(),
		createAssistanceTtsScriptScapeProjectAssetExtensionV1(),
	]);
	return Object.freeze<ScapeProjectAssetExtension>({
		...extension,
		async stageImportAssets(request) {
			const { rebindScapeAup4PreOriginClips } = await import('../common/editor/aup4-pre-origin.ts');
			request.signal?.throwIfAborted();
			rebindScapeAup4PreOriginClips(request.project, request.archiveProject, request.sourceIdMap);
			await extension.stageImportAssets(request);
		},
	});
}
