// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "dsp/saved_limiter.h"
#include "session_rack_settings.h"

#include <cmath>
#include <vector>

namespace soundscaper::tracktion_backend
{
struct SavedLimiterInsert
{
	struct Settings
	{
		double ceiling, lookahead, release;
		bool operator==(const Settings&) const = default;
	};
	struct State
	{
		SavedLimiterState dsp;
		SavedLimiterParameters parameters;
		std::vector<float> audioHistory;
		std::vector<SavedLimiterPeak> detectorHistory;
	};

	static constexpr const char* xmlType = "soundscaperSavedLimiter";
	static constexpr const char* effectType = "limiter";
	static constexpr const char* name = "Limiter";
	static constexpr const char* channelField = "soundscaperProgrammeChannels";
	static constexpr int fields = 3;

	template <typename Source>
	static Settings read(const Source& source)
	{
		return { rackSetting(source, "ceiling", -24, 0), rackSetting(source, "lookahead", 0, .1),
			rackSetting(source, "release", .01, 2) };
	}

	static bool compatible(const Settings& a, const Settings& b) { return a.lookahead == b.lookahead; }

	static std::size_t delay(double rate, const Settings& values)
	{
		return static_cast<std::size_t>(std::ceil(values.lookahead * rate));
	}

	static double latency(double rate, const Settings& values) { return static_cast<double>(delay(rate, values)) / rate; }

	static void allocate(State& state, double rate, int width, const Settings& values)
	{
		const auto frames = delay(rate, values);
		state.audioHistory.resize(static_cast<std::size_t>(width) * frames);
		state.detectorHistory.resize(frames == 0 ? 0 : frames + 1);
	}

	static void prepare(State* state, double rate, const Settings* values)
	{
		state->parameters = { std::pow(10.0, values->ceiling / 20), std::exp(-1.0 / (values->release * rate)), delay(rate, *values) };
	}

	static void reset(State* state) { soundscaper_tracktion_reset_saved_limiter(&state->dsp); }

	static void processKeyed(State* state, float* const* programme, std::size_t width, float* const* detector, std::size_t detectorWidth,
		std::size_t start, std::size_t frames)
	{
		soundscaper_tracktion_saved_limiter(&state->dsp, &state->parameters, state->audioHistory.data(),
			state->detectorHistory.data(), programme, width, detector, detectorWidth, start, frames);
	}
};
}
