// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include <cstddef>
#include <cstdint>

namespace tracktion::engine { struct SoundscaperFaderPoint; }

struct SavedCompressorSettings
{
	float threshold, knee, ratio, attack, release, makeupGain;
	bool operator==(const SavedCompressorSettings&) const = default;
};

struct SavedCompressorShape { float threshold, kneeEnd, kneeEndDb, kneeOutputDb, steepness, slope; };

struct SavedCompressorState
{
	SavedCompressorSettings controls;
	SavedCompressorShape shape;
	float postGain, automaticMakeup, detector, gain, attackDifference, target, slew, lastPeak, attenuation, detectorRelease;
	std::size_t cursor, primed, quantum;
};

struct SavedCompressorCurve { const tracktion::engine::SoundscaperFaderPoint* points; std::size_t count; float preview; };

extern "C" void soundscaper_tracktion_reset_saved_compressor(SavedCompressorState*);
extern "C" void soundscaper_tracktion_saved_compressor(SavedCompressorState*, const SavedCompressorSettings*, float* history,
	std::size_t delay, float* const* programme, std::size_t width, std::size_t start, std::size_t frames,
	double time, double rate, const SavedCompressorCurve*);
