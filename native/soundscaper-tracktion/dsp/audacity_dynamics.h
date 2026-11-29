// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "band_dynamics.h"

#include <cstddef>
#include <cstdint>

namespace soundscaper::tracktion_backend
{
inline constexpr std::size_t dynamicsBlockSize = 128;
inline constexpr std::size_t truePeakFactor = 4;
inline constexpr std::size_t truePeakFilterDelay = 32;

struct DynamicsParameters
{
	double threshold, makeup, knee, ratio, attackMs, releaseMs;
	bool operator==(const DynamicsParameters&) const = default;
};

struct AudacityDynamicsState
{
	double envelope, threshold, makeup, knee, slope, attack, release, detectorFloor, makeupLinear;
	std::size_t cursor, primed;
};

struct DynamicsOversampler
{
	double kernel[129];
	float up[32][33], down[32][129];
	std::size_t upCursor, downCursor;
};

extern "C" {
	void soundscaper_tracktion_prepare_dynamics(AudacityDynamicsState*, double, const DynamicsParameters*);
	void soundscaper_tracktion_reset_dynamics(AudacityDynamicsState*);
	void soundscaper_tracktion_prepare_true_peak(DynamicsOversampler*);
	void soundscaper_tracktion_reset_true_peak(DynamicsOversampler*);
	void soundscaper_tracktion_process_dynamics(AudacityDynamicsState*, float* const*, std::size_t, std::size_t, std::size_t,
		float*, double*, std::size_t, DynamicsOversampler*, float*, DynamicsPeaks*);
}
}
