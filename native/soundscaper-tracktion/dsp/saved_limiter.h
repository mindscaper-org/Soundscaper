// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include <cstddef>

namespace soundscaper::tracktion_backend
{
struct SavedLimiterPeak { float level; std::size_t position; };
struct SavedLimiterParameters { double ceiling, release; std::size_t delay; };
struct SavedLimiterState
{
	double gain;
	std::size_t audioCursor, primed, peakHead, peakCount, peakCursor;
};

extern "C" {
	void soundscaper_tracktion_reset_saved_limiter(SavedLimiterState*);
	void soundscaper_tracktion_saved_limiter(SavedLimiterState*, const SavedLimiterParameters*, float*, SavedLimiterPeak*,
		float* const*, std::size_t, float* const*, std::size_t, std::size_t, std::size_t);
}
}
