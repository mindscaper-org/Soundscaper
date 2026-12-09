/* SPDX-License-Identifier: AGPL-3.0-only */

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

type SourceMonitorPresentation = Readonly<{
	picturePreferred: boolean;
	setPicturePreferred(preferred: boolean): void;
}>;

const SourceMonitorPresentationContext = createContext<SourceMonitorPresentation | null>(null);

export function SourceMonitorPresentationProvider({ projectSession, selectedClipId, children }: {
	readonly projectSession: string;
	readonly selectedClipId: string | null;
	readonly children: ReactNode;
}) {
	const [target, setTarget] = useState({ projectSession, selectedClipId, picturePreferred: false });
	const sameSelection = target.projectSession === projectSession && target.selectedClipId === selectedClipId;
	// An explicit picture request overrides the clip that was selected at the time.
	if (!sameSelection) setTarget({ projectSession, selectedClipId, picturePreferred: false });
	const setPicturePreferred = useCallback((picturePreferred: boolean) => {
		setTarget(current => current.picturePreferred === picturePreferred ? current : { ...current, picturePreferred });
	}, []);
	const picturePreferred = sameSelection && target.picturePreferred;
	const presentation = useMemo(() => ({ picturePreferred, setPicturePreferred }), [picturePreferred, setPicturePreferred]);
	return <SourceMonitorPresentationContext.Provider value={presentation}>{children}</SourceMonitorPresentationContext.Provider>;
}

export function useSourceMonitorPresentation() {
	return useContext(SourceMonitorPresentationContext);
}
