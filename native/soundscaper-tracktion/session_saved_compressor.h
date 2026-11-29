// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "dsp/saved_compressor.h"
#include "session_rack_settings.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <limits>
#include <vector>

namespace soundscaper::tracktion_backend
{
using te::SoundscaperFaderPoint;
#include "tracktion-soundscaper-curve.inc"

struct SavedCompressorInsert
{
	using Settings = SavedCompressorSettings;
	using Curves = std::array<std::vector<SoundscaperFaderPoint>, 5>;
	struct State
	{
		SavedCompressorState dsp {};
		Settings settings {};
		Curves points;
		std::array<SavedCompressorCurve, 5> curves {};
		std::array<std::atomic<float>, 5> previews { noPreview, noPreview, noPreview, noPreview, noPreview };
		std::vector<float> history;
		std::size_t delay = 0;
		bool automated = false;
	};

	static constexpr const char* xmlType = "soundscaperSavedCompressor";
	static constexpr const char* effectType = "compressor";
	static constexpr const char* name = "Compressor";
	static constexpr const char* channelField = "soundscaperFilterChannels";
	static constexpr int fields = 6;
	static constexpr auto noPreview = std::numeric_limits<float>::quiet_NaN();
	struct Control { const char* name; const char* tag; double minimum, maximum; };
	static constexpr std::array controls {
		Control { "threshold", "SOUNDSCAPERTHRESHOLD", -100, 0 }, Control { "knee", "SOUNDSCAPERKNEE", 0, 40 },
		Control { "ratio", "SOUNDSCAPERRATIO", 1, 20 }, Control { "attack", "SOUNDSCAPERATTACK", 0, 1 },
		Control { "release", "SOUNDSCAPERRELEASE", .01, 2 },
	};

	template <typename Source>
	static Settings read(const Source& source)
	{
		const auto get = [&](const Control& control) { return static_cast<float>(rackSetting(source, control.name, control.minimum, control.maximum)); };
		return { get(controls[0]), get(controls[1]), get(controls[2]), get(controls[3]), get(controls[4]),
			static_cast<float>(rackSetting(source, "makeupGain", -24, 24)) };
	}

	static bool compatible(const Settings&, const Settings&) { return true; }

	static std::size_t delay(double rate)
	{
		return static_cast<std::size_t>(std::clamp(.006f * static_cast<float>(rate), 1.0f, 1023.0f));
	}

	static double latency(double rate, const Settings&) { return static_cast<double>(delay(rate)) / rate; }

	static void allocate(State& state, double rate, int width, const Settings&)
	{
		state.delay = delay(rate);
		state.history.resize(static_cast<std::size_t>(width) * state.delay);
	}

	static void readCurves(State& state, const juce::ValueTree& value)
	{
		state.automated = false;
		for (std::size_t i = 0; i < state.points.size(); ++i)
		{
			const auto& control = controls[i];
			auto& points = state.points[i];
			points = readSoundscaperFaderCurve(value.getChildWithName(control.tag), control.minimum, control.maximum);
			state.curves[i] = { points.data(), points.size(), noPreview };
			state.automated |= !points.empty();
		}
	}

	static void prepare(State* state, double, const Settings* settings) { state->settings = *settings; }
	static void reset(State* state) { soundscaper_tracktion_reset_saved_compressor(&state->dsp); }
	static void preview(State& state, std::size_t index, std::optional<float> value)
	{
		state.previews.at(index).store(value.value_or(noPreview), std::memory_order_relaxed);
	}

	static void processOnTimeline(State* state, float* const* programme, std::size_t width, std::size_t start,
		std::size_t frames, double time, double rate)
	{
		auto parameters = state->curves;
		auto automated = state->automated;
		for (std::size_t i = 0; i < parameters.size(); ++i)
		{
			parameters[i].preview = state->previews[i].load(std::memory_order_relaxed);
			automated |= std::isfinite(parameters[i].preview);
		}
		soundscaper_tracktion_saved_compressor(&state->dsp, &state->settings, state->history.data(), state->delay,
			programme, width, start, frames, time, rate, automated ? parameters.data() : nullptr);
	}
};
}
