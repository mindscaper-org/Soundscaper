/* SPDX-License-Identifier: AGPL-3.0-only */

import source from '../../../../config/assistance-kokoro-model-source-candidate.json' with { type: 'json' };
import type { KokoroVoice } from './kokoro-voices-v1.ts';

const digestsByName = new Map(source.onnxSource.artifacts.map(({ fileName, sha256 }) => [fileName, sha256]));

/** Project provenance records only the three artifacts consumed by this speech job. */
export function kokoroSpeechArtifactDigests(
	model: Readonly<{ modelId: string; version: string; artifactSha256s: readonly string[] }>, voice: KokoroVoice,
): readonly string[] {
	if (model.modelId !== source.modelId || model.version !== source.version) {
		throw new TypeError('The installed Kokoro model has an unrecognized identity.');
	}
	const digests = ['model.onnx', 'tokenizer.json', `${voice}.bin`].map(name => {
		const digest = digestsByName.get(name);
		if (!digest || !model.artifactSha256s.includes(digest)) {
			throw new TypeError('The selected Kokoro voice, network, and tokenizer must be authenticated.');
		}
		return digest;
	});
	return Object.freeze(digests.sort());
}
