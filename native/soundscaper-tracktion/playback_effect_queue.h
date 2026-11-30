// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "offline_effect.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstddef>
#include <optional>
#include <stdexcept>

namespace soundscaper::tracktion_backend
{
inline constexpr int playbackEffectBlockFrames = 128;

struct SoundscaperLiveEffectQueue;
struct SoundscaperEffectBlock
{
	std::uint32_t generation, sequence;
	std::array<float, playbackEffectBlockFrames> left, right;
};

extern "C" std::size_t soundscaper_live_effect_queue_bytes();
extern "C" void soundscaper_live_effect_queue_init(SoundscaperLiveEffectQueue*, std::uint32_t delayBlocks, bool strict);
extern "C" bool soundscaper_live_effect_missed_deadline(const SoundscaperLiveEffectQueue*);
extern "C" void soundscaper_live_effect_begin_epoch(const SoundscaperLiveEffectQueue*);
extern "C" void soundscaper_live_effect_process(const SoundscaperLiveEffectQueue*, float* left, float* right, std::size_t frames);
extern "C" bool soundscaper_live_effect_take_input(const SoundscaperLiveEffectQueue*, SoundscaperEffectBlock*);
extern "C" void soundscaper_live_effect_complete(const SoundscaperLiveEffectQueue*, const SoundscaperEffectBlock*);

class PlaybackEffectProcessor final
{
public:
	PlaybackEffectProcessor(std::unique_ptr<OfflineEffectInstance> effect, int sampleRate, int deviceFrames)
		: instance(std::move(effect)), storage(std::make_unique_for_overwrite<std::byte[]>(soundscaper_live_effect_queue_bytes())),
		  rate(sampleRate), deviceBlock(deviceFrames)
	{
		// Allow one full device callback plus four 128-frame scheduling slots.
		const auto buffered = deviceBlock + instance->schedulingFrames();
		const auto delayBlocks = (buffered + playbackEffectBlockFrames - 1) / playbackEffectBlockFrames + 4;
		latency = instance->latencyFrames() + delayBlocks * playbackEffectBlockFrames;
		soundscaper_live_effect_queue_init(queue(), static_cast<std::uint32_t>(delayBlocks), instance->schedulingFrames() != 0);
	}

	bool matches(int sampleRate, int deviceFrames) const noexcept
	{
		return sampleRate == rate && deviceFrames == deviceBlock && !failed.load(std::memory_order_relaxed);
	}
	double latencySeconds() const noexcept { return static_cast<double>(latency) / rate; }
	void beginEpoch() noexcept { soundscaper_live_effect_begin_epoch(queue()); }

	void process(float* left, float* right, int frames) noexcept
	{
		if (failed.load(std::memory_order_relaxed))
		{
			std::fill_n(left, frames, 0.0f);
			std::fill_n(right, frames, 0.0f);
			return;
		}
		soundscaper_live_effect_process(queue(), left, right, static_cast<std::size_t>(frames));
	}

	int service()
	{
		constexpr auto maximumBurst = 8;
		const auto finite = [](float sample) { return std::isfinite(sample); };
		SoundscaperEffectBlock block;
		int consumed = 0;
		try
		{
			if (soundscaper_live_effect_missed_deadline(queue()))
				throw std::runtime_error("AI denoising missed its processing deadline");
			while (consumed < maximumBurst && soundscaper_live_effect_take_input(queue(), &block))
			{
				if (completedGeneration != block.generation)
				{
					if (completedGeneration && !instance->resetStream())
						throw std::runtime_error("The live effect could not reset its input clock");
					completedGeneration = block.generation;
				}
				if (!instance->process(block.left, block.right) || !std::ranges::all_of(block.left, finite) || !std::ranges::all_of(block.right, finite))
					throw std::runtime_error("The live effect returned invalid audio");
				soundscaper_live_effect_complete(queue(), &block);
				++consumed;
			}
		}
		catch (...)
		{
			failed.store(true, std::memory_order_relaxed);
			throw;
		}
		return consumed;
	}

private:
	SoundscaperLiveEffectQueue* queue() noexcept { return reinterpret_cast<SoundscaperLiveEffectQueue*>(storage.get()); }

	std::unique_ptr<OfflineEffectInstance> instance;
	std::unique_ptr<std::byte[]> storage;
	int rate, deviceBlock, latency = 0;
	std::optional<std::uint32_t> completedGeneration;
	std::atomic_bool failed{false};
};
}
