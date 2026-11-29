/* SPDX-License-Identifier: AGPL-3.0-only */

import type * as WebAudioTimeline from '../common/editor/engine/web-audio-timeline-transport.ts';
import type * as WebAudioScheduler from '../common/editor/engine/web-audio-timeline-scheduler.ts';

const missingTracktionTransport = (): Error => new Error('A Tracktion timeline transport is required.');
const requireTracktionTransport = (): Promise<never> => Promise.reject(missingTracktionTransport());

export const playWebAudioTimeline: typeof WebAudioTimeline.playWebAudioTimeline = requireTracktionTransport;
export const playWebAudioTimelineAt: typeof WebAudioTimeline.playWebAudioTimelineAt = requireTracktionTransport;
export const playWebAudioTimelineSpeed: typeof WebAudioTimeline.playWebAudioTimelineSpeed = requireTracktionTransport;
export const scrubWebAudioTimeline: typeof WebAudioTimeline.scrubWebAudioTimeline = requireTracktionTransport;
export const scheduleWebAudioTimeline: typeof WebAudioScheduler.scheduleWebAudioTimeline = requireTracktionTransport;

export const scheduleWebAudioTimelineLoop: typeof WebAudioScheduler.scheduleWebAudioTimelineLoop = () => {
	throw missingTracktionTransport();
};
