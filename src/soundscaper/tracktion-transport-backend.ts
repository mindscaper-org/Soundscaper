/* SPDX-License-Identifier: AGPL-3.0-only */

import type * as WebAudioTimeline from '../common/editor/engine/web-audio-timeline-transport.ts';

const requireTracktionTransport = (): Promise<never> => Promise.reject(new Error('A Tracktion timeline transport is required.'));

export const playWebAudioTimeline: typeof WebAudioTimeline.playWebAudioTimeline = requireTracktionTransport;
export const playWebAudioTimelineAt: typeof WebAudioTimeline.playWebAudioTimelineAt = requireTracktionTransport;
export const playWebAudioTimelineSpeed: typeof WebAudioTimeline.playWebAudioTimelineSpeed = requireTracktionTransport;
export const scrubWebAudioTimeline: typeof WebAudioTimeline.scrubWebAudioTimeline = requireTracktionTransport;
