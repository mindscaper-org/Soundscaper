/* SPDX-License-Identifier: AGPL-3.0-only */

// Bootstrap downloads run before npm ci; keep this module dependency-free.
import { setTimeout as delay } from 'node:timers/promises';
import { fetchGithubReleaseAsset, isTransientCiDownloadFailure } from './ci-github-release-fetch.mjs';

class DownloadResponseError extends Error {
	constructor(status) {
		super(`CI archive download failed: HTTP ${status}.`);
		this.status = status;
	}
}

/**
 * @template T
 * @param {() => Promise<T>} transfer
 * @param {(milliseconds: number) => Promise<unknown>} [wait]
 * @returns {Promise<T>}
 */
export async function retryCiDownload(transfer, wait = delay) {
	for (let attempt = 0; ; attempt += 1) {
		try { return await transfer(); }
		catch (error) {
			if (attempt >= 2 || !isTransientCiDownloadFailure(error)) throw error;
			await wait(500 * 2 ** attempt);
		}
	}
}

/**
 * Retry only transport failures, consuming a fresh bounded body each time.
 * Callers authenticate the returned bytes against their existing source pins.
 * @param {string} url
 * @param {{maximumBytes: number, timeoutMs?: number, redirect?: RequestRedirect, fetchImpl?: typeof fetch, wait?: (milliseconds: number) => Promise<unknown>}} options
 */
export async function downloadCiBytes(url, {
	maximumBytes, timeoutMs = 60_000, redirect = 'follow', fetchImpl = globalThis.fetch, wait = delay,
}) {
	return await retryCiDownload(async () => {
		const response = await fetchGithubReleaseAsset(url, {
			redirect, signal: AbortSignal.timeout(timeoutMs),
		}, { fetchImpl });
		if (!response.ok) {
			await response.body?.cancel().catch(() => undefined);
			throw new DownloadResponseError(response.status);
		}
		const chunks = [];
		let received = 0;
		for await (const chunk of response.body) {
			received += chunk.byteLength;
			if (received > maximumBytes) throw new Error(`${url} sent more than its pinned ${maximumBytes} bytes.`);
			chunks.push(chunk);
		}
		return Buffer.concat(chunks);
	}, wait);
}
