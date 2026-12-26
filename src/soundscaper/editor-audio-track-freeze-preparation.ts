/* SPDX-License-Identifier: AGPL-3.0-only */

/** A replacement playback check takes over PCM verification for the same project. */
export function createSoundscaperFreezePreparations() {
	const preparations = new Map<string, AbortController>();
	let disposed = false;
	return { run, dispose };

	async function run(projectId: string, signal: AbortSignal | undefined, verify: (scope: AbortSignal) => Promise<boolean>): Promise<boolean> {
		signal?.throwIfAborted();
		if (disposed) return false;
		const preparation = new AbortController();
		const previous = preparations.get(projectId);
		preparations.set(projectId, preparation);
		previous?.abort();
		const scope = signal ? AbortSignal.any([signal, preparation.signal]) : preparation.signal;
		try { return await verify(scope); }
		catch (error) {
			signal?.throwIfAborted();
			if (preparation.signal.aborted) return false;
			throw error;
		} finally {
			if (preparations.get(projectId) === preparation) preparations.delete(projectId);
		}
	}

	function dispose(): void {
		disposed = true;
		for (const preparation of preparations.values()) preparation.abort();
		preparations.clear();
	}
}
