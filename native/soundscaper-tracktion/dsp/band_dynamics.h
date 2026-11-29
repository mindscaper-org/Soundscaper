// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include <cstddef>

namespace soundscaper::tracktion_backend
{
struct BandCrossover { double coefficient, target, smoothing; };
struct BandCrossoverHistory { double previous, state; };
struct BandCompressor
{
	double energy, reduction, detector, threshold, kneeFloor, slope, attack, release, maximum;
};

struct DeesserSettings
{
	double frequency, threshold, reduction, attack, release;
	bool operator==(const DeesserSettings&) const = default;
};
struct DeesserState
{
	BandCrossover crossover;
	BandCompressor compressor;
	BandCrossoverHistory history[32][2];
};

struct BandSettings
{
	double threshold, ratio, makeup;
	bool operator==(const BandSettings&) const = default;
};
struct MultibandSettings
{
	double lower, upper, attack, release;
	BandSettings bands[3];
	bool operator==(const MultibandSettings&) const = default;
};
struct MultibandState
{
	BandCrossover lower, upper;
	BandCompressor compressors[3];
	BandCrossoverHistory history[32][2];
	double makeup[3], targetMakeup[3], smoothing;
};
struct DynamicsPeaks { double input, output, reductionDb; };

extern "C" {
	void soundscaper_tracktion_prepare_deesser(DeesserState*, double, const DeesserSettings*);
	void soundscaper_tracktion_reset_deesser(DeesserState*);
	void soundscaper_tracktion_deesser(DeesserState*, float* const*, std::size_t, std::size_t, std::size_t);
	void soundscaper_tracktion_prepare_multiband(MultibandState*, double, const MultibandSettings*);
	void soundscaper_tracktion_reset_multiband(MultibandState*);
	void soundscaper_tracktion_multiband(MultibandState*, float* const*, std::size_t, std::size_t, std::size_t, DynamicsPeaks*);
}
}
