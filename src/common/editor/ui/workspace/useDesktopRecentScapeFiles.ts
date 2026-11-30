/* SPDX-License-Identifier: AGPL-3.0-only */
import { useEffect, useState } from 'react';
import type { DesktopScapeFilePort, ScapeFileReference } from '../../desktop-scape-file-port.ts';

export function useDesktopRecentScapeFiles(files: DesktopScapeFilePort | null | undefined): readonly ScapeFileReference[] {
	const [recent, setRecent] = useState<readonly ScapeFileReference[]>([]);
	useEffect(() => {
		if (!files) return;
		let request = 0;
		const reload = (): void => {
			const current = ++request;
			void files.recent().then(entries => {
				if (current === request) setRecent(entries);
			}).catch(() => undefined);
		};
		const unsubscribe = files.subscribe(reload);
		reload();
		return () => { request++; unsubscribe(); };
	}, [files]);
	return recent;
}
