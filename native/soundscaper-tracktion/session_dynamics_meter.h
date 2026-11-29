// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "dsp/band_dynamics.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <memory>

namespace soundscaper::tracktion_backend
{
class RackDynamicsMeter
{
public:
	// The audio thread only collects while the activity panel requests a window.
	DynamicsPeaks* begin()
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

	juce::var read(const char* effectType)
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
		value->setProperty("effectType", effectType);
		value->setProperty("frames", static_cast<juce::int64>(result.frames));
		value->setProperty("seconds", static_cast<double>(result.frames) / result.rate);
		value->setProperty("inputPeak", result.peaks.input);
		value->setProperty("outputPeak", result.peaks.output);
		value->setProperty("reductionDb", result.peaks.reductionDb);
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
		DynamicsPeaks peaks;
		std::size_t frames;
		juce::int64 sequence;
		std::uint32_t epoch;
		double rate;
	};

	void clearWindow()
	{
		collecting = false;
		frames = 0;
		peaks = { 0, 0, 0 };
	}

	std::atomic<bool> requested { false };
	std::atomic<std::uint32_t> epoch { 0 };
	juce::SpinLock lock;
	Snapshot latest {};
	DynamicsPeaks peaks { 0, 0, 0 };
	std::size_t frames = 0;
	juce::int64 sequence = 0;
	bool collecting = false;
};
}
