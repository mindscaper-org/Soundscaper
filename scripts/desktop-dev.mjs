/* SPDX-License-Identifier: AGPL-3.0-only */

import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

import { resolveDesktopProductId } from './desktop-prepare.mjs';

const root = resolve(import.meta.dirname, '..');
const product = resolveDesktopProductId(process.env.SCAPE_PRODUCT);
const options = { cwd: root, stdio: 'inherit' };

if (product === 'soundscaper') {
	execFileSync(process.execPath, ['scripts/test-tracktion-session.mjs', '--build-peer'], options);
	execFileSync(process.execPath, ['scripts/build-tracktion-editor.mjs'], options);
} else {
	execFileSync(process.execPath, ['scripts/desktop-prepare.mjs'], options);
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const application = product === 'soundscaper' ? root : resolve(root, '.desktop-build/app');
execFileSync(process.execPath, ['node_modules/electron/cli.js', application, ...process.argv.slice(2)], { ...options, env });
