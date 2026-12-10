/* SPDX-License-Identifier: AGPL-3.0-only */

import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

export async function assertNoTimelineCodecPayload({ rendererRoot, productId }) {
	const assets = await readdir(join(rendererRoot, 'assets'));
	const payload = assets.find(name => /^(?:wma|legacy-audio|musepack|ape-encoder|amr|sndfile-codec|wmv)(?:-[\w-]+)?\.wasm$/u.test(name));
	if (payload) throw new Error(`${payload} requires its corresponding-source staging on ${productId}.`);
}
