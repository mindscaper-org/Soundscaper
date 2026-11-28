/* SPDX-License-Identifier: AGPL-3.0-only */

import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const args = ['node_modules/vite/bin/vite.js', 'build', '--outDir', '.desktop-build/tracktion-editor'];
const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit',
	env: { ...process.env, SCAPE_PRODUCT: 'soundscaper', SCAPE_DESKTOP_CODEC_RUNTIME: 'main-process' } });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
