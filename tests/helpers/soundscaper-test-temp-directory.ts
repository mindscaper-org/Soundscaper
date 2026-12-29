/* SPDX-License-Identifier: AGPL-3.0-only */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

export async function createTestTempDirectory(
	context: Pick<TestContext, 'after'>,
	prefix: string,
): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), prefix));
	context.after(() => rm(directory, { recursive: true, force: true }));
	return directory;
}
