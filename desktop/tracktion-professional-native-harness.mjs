/* SPDX-License-Identifier: AGPL-3.0-only */

import { createRequire } from 'node:module';
import { join } from 'node:path';
import { app, utilityProcess } from 'electron/main';
import { runSoundscaperProfessionalNativeUtilitySmoke } from './soundscaper-professional-native-utility-smoke.mjs';

if (process.argv.some(value => value.startsWith('--soundscaper-professional-native-utility-smoke='))) {
	void app.whenReady().then(async () => {
		await runSoundscaperProfessionalNativeUtilitySmoke({
			argv: process.argv, packaged: app.isPackaged, utilityProcess,
			helperPath: join(import.meta.dirname, 'soundscaper-professional-native-utility-smoke-helper.js'),
			log: console.log,
		});
		app.exit(0);
	}).catch(error => { console.error(error); app.exit(1); });
} else {
	// Register the normal editor's privileged scheme before Electron is ready.
	createRequire(import.meta.url)('./tracktion-main.mjs');
}
