// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "session_rack_settings.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <vector>

namespace soundscaper::tracktion_backend
{
struct DuckControls
{
	double amount, thresholdPower;
	std::int64_t outerDown, outerUp, fadeDown, fadeUp, minimumPause, delay;
};

struct DuckRegion { std::int64_t start, end; };

struct DuckStream
{
	std::array<double, 100> rmsWindow;
	double rmsSum;
	std::int64_t frame, openStart, pause;
	std::size_t rmsCursor, delayCursor, regionCursor, regionCount;
	bool open, orderedRegions;
};

extern "C" void soundscaper_tracktion_auto_duck(DuckStream*, const DuckControls*, float*, DuckRegion*, std::size_t,
	float* const*, std::size_t, const float*, std::size_t, std::size_t);

struct AutoDuckInsert
{
	struct Settings
	{
		double amount, threshold, maximumPause, outerDown, outerUp, innerDown, innerUp;
		bool operator==(const Settings&) const = default;
	};
	struct State
	{
		DuckStream stream {};
		DuckControls controls {};
		std::vector<float> history;
		std::vector<DuckRegion> regions;
	};

	static constexpr const char* xmlType = "soundscaperAutoDuck";
	static constexpr const char* effectType = "audacity-auto-duck";
	static constexpr const char* name = "Auto Duck";
	static constexpr const char* channelField = "soundscaperFilterChannels";
	static constexpr int fields = 7;

	template <typename Source>
	static Settings read(const Source& source)
	{
		return { rackSetting(source, "duckAmountDb", -24, 0), rackSetting(source, "thresholdDb", -100, 0),
			rackSetting(source, "maximumPause", 0, 7), rackSetting(source, "outerFadeDown", 0, 3),
			rackSetting(source, "outerFadeUp", 0, 3), rackSetting(source, "innerFadeDown", 0, 3), rackSetting(source, "innerFadeUp", 0, 3) };
	}

	static bool compatible(const Settings& before, const Settings& after, double rate)
	{
		return geometry(before, rate).delay == geometry(after, rate).delay;
	}

	static double latency(double rate, const Settings& values) { return static_cast<double>(geometry(values, rate).delay) / rate; }

	static void allocate(State& state, double rate, int width, const Settings& values)
	{
		const auto delay = static_cast<std::size_t>(geometry(values, rate).delay);
		state.history.resize(static_cast<std::size_t>(width) * (delay + 1));
		// One completed region takes at least two input frames. Reserve room
		// before playback even when a live edit shortens the required pause.
		state.regions.resize(delay / 2 + 3);
	}

	static void prepare(State* state, double rate, const Settings* values) { state->controls = geometry(*values, rate); }
	static void reset(State* state) { state->stream = {}; }
	static void processKeyed(State* state, float* const* channels, std::size_t width, float* const* detector,
		std::size_t detectorWidth, std::size_t start, std::size_t frames)
	{
		soundscaper_tracktion_auto_duck(&state->stream, &state->controls, state->history.data(), state->regions.data(),
			state->regions.size(), channels, width, detectorWidth > 0 ? detector[0] : nullptr, start, frames);
	}

private:
	static DuckControls geometry(const Settings& values, double rate)
	{
		const auto frames = [rate](double seconds) { return static_cast<std::int64_t>(std::llround(seconds * rate)); };
		const auto threshold = std::pow(10.0, values.threshold / 20.0);
		const auto outerDown = frames(values.outerDown);
		const auto minimumPause = frames(std::max(values.maximumPause, values.outerDown + values.outerUp));
		return { values.amount, threshold * threshold * 100.0, outerDown, frames(values.outerUp),
			std::max<std::int64_t>(1, frames(values.outerDown + values.innerDown)),
			std::max<std::int64_t>(1, frames(values.outerUp + values.innerUp)), minimumPause,
			std::max(outerDown, minimumPause + frames(values.innerUp)) };
	}
};
}
