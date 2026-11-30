/* SPDX-License-Identifier: AGPL-3.0-only */
import type { ScapeAssetDescriptor } from '../../../../scape/archive-envelope.ts';
import type { createAudioEditorFileService } from '../../../file-service.js';
import type { ScapeArchiveByteSource } from '../../../../scape/archive-byte-source.ts';
import type { SubprojectDocument } from '../../document/subproject-actions.ts';
import type { createControllerBindings } from '../controller-bindings.ts';

export function createDesktopSubprojectFileRuntime(
	fileService: ReturnType<typeof createAudioEditorFileService>,
	readScape: ReturnType<typeof createControllerBindings>['readSubprojectScape'],
) {
	const files = fileService.scapeFiles;
	if (!files) return undefined;
	type ReadResult = Awaited<ReturnType<typeof readScape>>;
	function admit(result: ReadResult): SubprojectDocument {
		if (result.readOnly || result.project.schemaFamily !== 'soundscaper') {
			throw new RangeError('Choose an editable Soundscaper project file.');
		}
		return result.project as unknown as SubprojectDocument;
	}
	return Object.freeze({
		version: files.version,
		async choose() {
			const [descriptor] = await fileService.chooseFiles({ purpose: 'scape' });
			if (!descriptor) return null;
			return await fileService.withScapeReadDescriptor(descriptor, {}, async (source: ScapeArchiveByteSource) => {
				const project = admit(await readScape(source, true));
				const fileId = await files.remember(source);
				if (!fileId) throw new Error('The selected Scape file could not be linked.');
				return { fileId, project };
			});
		},
		async read(fileId: string, documentOnly: boolean, signal?: AbortSignal) {
			const file = await files.open(fileId);
			if (!file) return null;
			return await fileService.withScapeReadDescriptor(file.descriptor, { signal }, async (source: ScapeArchiveByteSource) => {
				const result: ReadResult = await readScape(source, documentOnly, signal);
				try {
					if (file.version !== await files.version(fileId)) {
						throw new DOMException('The Scape project changed while it was being read.', 'AbortError');
					}
					const assets = result.manifest.assets as readonly ScapeAssetDescriptor[];
					const assetProof = documentOnly ? JSON.stringify(assets.map(({ sourceId, kind, sha256 }) =>
						JSON.stringify([sourceId, kind, sha256])).sort()) : undefined;
					return { version: file.version, project: admit(result), close: result.closeStagedRead, assetProof };
				} catch (error) {
					await result.closeStagedRead?.();
					throw error;
				}
			});
		},
	});
}
