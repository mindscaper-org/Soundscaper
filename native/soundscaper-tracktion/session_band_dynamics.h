// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "dsp/band_dynamics.h"
#include "session_rack_settings.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <memory>

namespace soundscaper::tracktion_backend
{
struct DeesserInsert
{
	using Settings = DeesserSettings;
	using State = DeesserState;
	static constexpr const char* xmlType = "soundscaperDeesser";
	static constexpr const char* effectType = "deesser";
	static constexpr const char* name = "De-esser";
	static constexpr const char* channelField = "soundscaperFilterChannels";
	static constexpr int fields = 5;
	static constexpr auto prepare = soundscaper_tracktion_prepare_deesser;
	static constexpr auto reset = soundscaper_tracktion_reset_deesser;
	static constexpr auto process = soundscaper_tracktion_deesser;

	template <typename Source>
	static Settings read(const Source& value)
	{
		return { rackSetting(value, "frequency", 1000, 16'000), rackSetting(value, "threshold", -60, 0),
			rackSetting(value, "reduction", 0, 24), rackSetting(value, "attack", .0001, .1), rackSetting(value, "release", .01, 1) };
	}
	static bool compatible(const Settings&, const Settings&) { return true; }
};

class BandDynamicsMeter
{
public:
	// The audio thread only collects while the activity panel requests a window.
	BandPeaks* begin()
	{
		if (!collecting) collecting = requested.exchange(false, std::memory_order_acquire);
		return collecting ? &peaks : nullptr;
	}

	void finish(std::size_t length, double rate)
	{
		frames += length;
		if (frames < static_cast<std::size_t>(std::max(1.0, std::round(rate / 60)))) return;
		const juce::SpinLock::ScopedTryLockType hold(lock);
		if (!hold.isLocked()) return;
		latest = { peaks, frames, ++sequence, epoch.load(std::memory_order_relaxed), rate };
		clearWindow();
	}

	juce::var read()
	{
		Snapshot result;
		{
			const juce::SpinLock::ScopedLockType hold(lock);
			result = latest;
		}
		requested.store(true, std::memory_order_release);
		if (result.frames == 0 || result.epoch != epoch.load(std::memory_order_acquire)) return {};
		auto value = std::make_unique<juce::DynamicObject>();
		value->setProperty("sequence", result.sequence);
		value->setProperty("effectType", "multiband-compressor");
		value->setProperty("frames", static_cast<juce::int64>(result.frames));
		value->setProperty("seconds", static_cast<double>(result.frames) / result.rate);
		value->setProperty("inputPeak", result.peaks.input);
		value->setProperty("outputPeak", result.peaks.output);
		value->setProperty("reductionDb", 20 * std::log10(std::max(1e-30, result.peaks.minimumGain)));
		return juce::var(value.release());
	}

	void reset()
	{
		epoch.fetch_add(1, std::memory_order_release);
		if (collecting) requested.store(true, std::memory_order_release);
		clearWindow();
	}

private:
	struct Snapshot
	{
		BandPeaks peaks;
		std::size_t frames;
		juce::int64 sequence;
		std::uint32_t epoch;
		double rate;
	};

	void clearWindow()
	{
		collecting = false;
		frames = 0;
		peaks = { 0, 0, 1 };
	}

	std::atomic<bool> requested { false };
	std::atomic<std::uint32_t> epoch { 0 };
	juce::SpinLock lock;
	Snapshot latest {};
	BandPeaks peaks { 0, 0, 1 };
	std::size_t frames = 0;
	juce::int64 sequence = 0;
	bool collecting = false;
};

struct MultibandInsert
{
	using Settings = MultibandSettings;
	struct State { MultibandState dsp; BandDynamicsMeter meter; double rate; };
	static constexpr const char* xmlType = "soundscaperMultibandCompressor";
	static constexpr const char* effectType = "multiband-compressor";
	static constexpr const char* name = "Multiband Compressor";
	static constexpr const char* channelField = "soundscaperFilterChannels";
	static constexpr int fields = 13;

	template <typename Source>
	static Settings read(const Source& value)
	{
		return {
			rackSetting(value, "lowCrossover", 40, 2000), rackSetting(value, "highCrossover", 2500, 16'000),
			rackSetting(value, "attack", .0001, .1), rackSetting(value, "release", .01, 1),
			{
				{ rackSetting(value, "lowThreshold", -60, 0), rackSetting(value, "lowRatio", 1, 20), rackSetting(value, "lowGain", -12, 12) },
				{ rackSetting(value, "midThreshold", -60, 0), rackSetting(value, "midRatio", 1, 20), rackSetting(value, "midGain", -12, 12) },
				{ rackSetting(value, "highThreshold", -60, 0), rackSetting(value, "highRatio", 1, 20), rackSetting(value, "highGain", -12, 12) },
			},
		};
	}
	static bool compatible(const Settings&, const Settings&) { return true; }
	static void prepare(State* state, double rate, const Settings* settings)
	{
		state->rate = rate;
		soundscaper_tracktion_prepare_multiband(&state->dsp, rate, settings);
	}
	static void reset(State* state)
	{
		soundscaper_tracktion_reset_multiband(&state->dsp);
		state->meter.reset();
	}
	static void process(State* state, float* const* channels, std::size_t width, std::size_t start, std::size_t frames)
	{
		auto* peaks = state->meter.begin();
		soundscaper_tracktion_multiband(&state->dsp, channels, width, start, frames, peaks);
		if (peaks) state->meter.finish(frames, state->rate);
	}
	static juce::var analysis(State& state) { return state.meter.read(); }
};
}
