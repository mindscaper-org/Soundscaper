/* SPDX-License-Identifier: AGPL-3.0-only */

import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { stageTracktionProjectLibrary } from './lib/tracktion-desktop-staging.mjs';

const root = resolve(import.meta.dirname, '..');
const args = ['node_modules/vite/bin/vite.js', 'build', '--outDir', '.desktop-build/tracktion-editor'];
const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit',
	env: { ...process.env, SCAPE_PRODUCT: 'soundscaper', SCAPE_DESKTOP_CODEC_RUNTIME: 'main-process' } });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
if (result.status === 0) await stageTracktionProjectLibrary(join(root, 'desktop'), join(root, '.desktop-build/tracktion-library'));
