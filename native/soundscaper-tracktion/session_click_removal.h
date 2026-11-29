// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "session_rack_settings.h"

#include <array>
#include <cmath>
#include <cstddef>
#include <memory>
#include <vector>

namespace soundscaper::tracktion_backend
{
struct ClickRemovalStream
{
	static constexpr std::size_t window = 8'192, hop = window / 2;
	using Input = std::array<float, window>;
	using Output = std::array<float, hop>;
	using Squares = std::array<double, window>;
	using Limits = std::array<double, hop>;
	std::size_t fill = 0, output = hop;
	bool firstPlane = true;
};

extern "C" void soundscaper_tracktion_click_removal(ClickRemovalStream*, ClickRemovalStream::Input*, ClickRemovalStream::Output*,
	ClickRemovalStream::Squares*, ClickRemovalStream::Limits*, float* const*, std::size_t, std::size_t, std::size_t, double, std::size_t);

struct ClickRemovalInsert
{
	struct Settings
	{
		double threshold;
		std::size_t maximumWidth;
		bool operator==(const Settings&) const = default;
	};
	struct Workspace
	{
		std::vector<ClickRemovalStream::Input> input;
		std::vector<ClickRemovalStream::Output> output;
		ClickRemovalStream::Squares squares;
		ClickRemovalStream::Limits limits;
	};
	struct State
	{
		ClickRemovalStream stream;
		std::unique_ptr<Workspace> workspace;
		Settings settings {};
	};

	static constexpr const char* xmlType = "soundscaperClickRemoval";
	static constexpr const char* effectType = "audacity-click-removal";
	static constexpr const char* name = "Click Removal";
	static constexpr const char* channelField = "soundscaperFilterChannels";
	static constexpr int fields = 2;

	template <typename Source>
	static Settings read(const Source& source)
	{
		const auto threshold = rackSetting(source, "threshold", 0, 900);
		const auto maximum = rackSetting(source, "maximumWidth", 0, 40);
		if (threshold != std::trunc(threshold) || maximum != std::trunc(maximum))
			throw std::invalid_argument("Click Removal requires whole numbers");
		return { threshold, static_cast<std::size_t>(maximum) };
	}

	static bool active(const Settings& settings) { return settings.threshold != 0 && settings.maximumWidth != 0; }
	static bool compatible(const Settings& a, const Settings& b) { return active(a) == active(b); }
	static double latency(double rate, const Settings& settings)
	{
		return active(settings) ? static_cast<double>(ClickRemovalStream::window - 1) / rate : 0;
	}

	static void allocate(State& state, double, int width, const Settings& settings)
	{
		state.workspace.reset();
		if (active(settings))
		{
			state.workspace = std::make_unique<Workspace>();
			state.workspace->input.resize(static_cast<std::size_t>(width));
			state.workspace->output.resize(static_cast<std::size_t>(width));
		}
	}
	static void prepare(State* state, double, const Settings* settings) { state->settings = *settings; }
	static void reset(State* state) { state->stream = {}; }
	static void process(State* state, float* const* channels, std::size_t width, std::size_t start, std::size_t frames)
	{
		if (auto* work = state->workspace.get())
			soundscaper_tracktion_click_removal(&state->stream, work->input.data(), work->output.data(), &work->squares, &work->limits,
				channels, width, start, frames, state->settings.threshold, state->settings.maximumWidth);
	}
};
}
