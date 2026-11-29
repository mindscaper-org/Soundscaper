// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include <cstddef>
#include <cstdint>

namespace soundscaper::tracktion_backend
{
struct DistortionSettings
{
	double thresholdDb, noiseFloorDb, amount, level;
	std::uint32_t mode, repeats;
	bool operator==(const DistortionSettings&) const = default;
};

struct DistortionCurve
{
	double table[2049], inputGain, wetGain, dryGain;
};

struct DistortionDcHistory
{
	double sum;
	std::size_t size, position;
};

extern "C" {
	void soundscaper_tracktion_prepare_distortion(DistortionCurve*, const DistortionSettings*);
	void soundscaper_tracktion_distortion(const DistortionCurve*, float* const*, std::size_t, std::size_t, std::size_t,
		DistortionDcHistory*, float*, std::size_t);
}
}
