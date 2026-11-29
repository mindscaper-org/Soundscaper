/* SPDX-License-Identifier: AGPL-3.0-only */

import { readClosedDomainRecord } from '../src/common/foundation/closed-domain-value.ts';
import { TRACKTION_BLOCK_FRAMES } from '../src/soundscaper/tracktion-audio-queue.ts';
import type { TracktionHostedOutputPacket } from '../src/soundscaper/tracktion-hosted-output-contract.ts';

export function readTracktionHostedOutput(value: unknown, blocks: number): TracktionHostedOutputPacket<string> {
	const { frames, ended, pcm } = readClosedDomainRecord(value, 'Tracktion hosted audio packet', ['frames', 'ended', 'pcm']);
	const requested = blocks * TRACKTION_BLOCK_FRAMES;
	if (typeof frames !== 'number' || !Number.isSafeInteger(frames) || frames < 0 || frames > requested
		|| typeof ended !== 'boolean' || (!ended && frames !== requested) || typeof pcm !== 'string') {
		throw new TypeError('The Tracktion hosted audio packet is invalid.');
	}
	const bytes = Math.ceil(frames / TRACKTION_BLOCK_FRAMES) * TRACKTION_BLOCK_FRAMES * 2 * Float32Array.BYTES_PER_ELEMENT;
	if (pcm.length !== Math.ceil(bytes / 3) * 4 || !/^[a-z0-9+/]*={0,2}$/iu.test(pcm) || Buffer.byteLength(pcm, 'base64') !== bytes) {
		throw new TypeError('The Tracktion hosted audio packet has the wrong size.');
	}
	return { frames, ended, pcm };
}
