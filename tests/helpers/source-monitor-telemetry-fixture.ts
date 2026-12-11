/* SPDX-License-Identifier: AGPL-3.0-only */

const stoppedSnapshot = Object.freeze({ positionFrame: 0 });

export const stoppedSourceMonitorTelemetry = {
	getTelemetrySnapshot: () => stoppedSnapshot,
	subscribeTelemetry: () => () => undefined,
};
