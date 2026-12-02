#!/usr/bin/env node
/* SPDX-License-Identifier: AGPL-3.0-only */

import { createHash } from 'node:crypto';
import { appendFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { configureCiArtifactFetch } from './lib/ci-artifact-fetch.ts';
import { buildDesktopAssistanceEnginePart } from './lib/desktop-assistance-engine-parts.ts';

const familyId = process.env.SOUNDSCAPER_ASSISTANCE_ENGINE_FAMILY ?? '';
if (process.argv[2] === 'cache-key') {
	const { ImageOS, ImageVersion, ENGINE_BUILD_INPUTS } = process.env;
	if (ImageOS && ImageVersion && /^[a-f\d]{64}$/u.test(ENGINE_BUILD_INPUTS ?? '')) {
		const identity = [familyId, process.platform, process.arch, process.version, ImageOS, ImageVersion, ENGINE_BUILD_INPUTS];
		console.log(`key=${createHash('sha256').update(JSON.stringify(identity)).digest('hex')}`);
	} else {
		console.warn('Engine cache unavailable because the runner image or recipe identity is missing.');
	}
} else {
	configureCiArtifactFetch();
	const repositoryRoot = resolve(import.meta.dirname, '..');
	const reused = await buildDesktopAssistanceEnginePart({
		familyId,
		targetId: `${process.env.SOUNDSCAPER_DESKTOP_TARGET_PLATFORM}-${process.env.SOUNDSCAPER_DESKTOP_TARGET_ARCH}`,
		sourceRevision: process.env.SOUNDSCAPER_SOURCE_REVISION,
		partRoot: resolve(repositoryRoot, '.native-build/assistance-engine-parts', familyId),
		cacheRoot: resolve(repositoryRoot, '.native-build/assistance-runtimes'),
		buildKey: process.env.SOUNDSCAPER_ASSISTANCE_ENGINE_BUILD_KEY || undefined,
	});
	if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `reused=${reused}\n`);
	console.log(`${reused ? 'Reused' : 'Built'} authenticated ${familyId} Windows ARM engine part.`);
}
