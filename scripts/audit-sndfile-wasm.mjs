/* SPDX-License-Identifier: AGPL-3.0-only */
import { resolve } from 'node:path';
import { auditSndfileWasm } from './lib/sndfile-wasm-corresponding-source.mjs';

await auditSndfileWasm(resolve(import.meta.dirname, '..'));
console.log('Verified the pinned libsndfile WASM and loader.');
