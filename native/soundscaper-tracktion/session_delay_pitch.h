// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "StaffPad/TimeAndPitch.h"

#include <algorithm>
#include <bit>
#include <cmath>
#include <cstddef>
#include <memory>
#include <vector>

namespace soundscaper::tracktion_backend
{
struct DelayPitchGeometry
{
	static constexpr int block = 1024;
	int fft, delivery;
	double ratio;

	static DelayPitchGeometry at(double rate, double shift)
	{
		const auto fft = 1 << (12 + static_cast<int>(std::floor(std::log2(rate / 44100.0) + .5)));
		const auto ratio = std::pow(2.0, shift / 12.0);
		const auto delivery = static_cast<int>(std::ceil(fft / 4.0 * std::max(1.0, 1.0 / ratio))) + block + 1;
		return { fft, delivery, ratio };
	}
	std::size_t latency() const
	{
		const auto pitch = static_cast<float>(ratio);
		const auto coefficient = pitch < 1.f ? 1.f / 3.f : 2.f / 3.f;
		const auto nativeDelay = static_cast<int>(static_cast<float>(fft - fft / 4 + 3) * (pitch * coefficient + (1.f - coefficient)));
		return static_cast<std::size_t>(delivery + nativeDelay);
	}
};

/** One cumulative StaffPad pitch stage, on the same clock regardless of Tracktion's block geometry. */
class DelayPitchStage
{
public:
	DelayPitchStage(DelayPitchGeometry spec, std::size_t width)
		: geometry(spec), channels(width), capacity(std::bit_ceil(static_cast<std::size_t>(2 * (spec.fft + spec.delivery)))),
		  input(channels * DelayPitchGeometry::block), extracted(channels * DelayPitchGeometry::block), queue(channels * capacity)
	{
		for (std::size_t channel = 0; channel < channels; channel += 2)
		{
			auto processor = std::make_unique<staffpad::TimeAndPitch>(geometry.fft);
			processor->setup(static_cast<int>(std::min<std::size_t>(2, channels - channel)), DelayPitchGeometry::block);
			groups.push_back(std::move(processor));
		}
		reset();
	}

	void reset()
	{
		for (const auto& processor : groups)
		{
			processor->reset();
			processor->setTimeStretchAndPitchFactor(1, 1);
			processor->setTimeStretchAndPitchFactor(1, geometry.ratio);
		}
		received = 0;
		read = 0;
		available = static_cast<std::size_t>(geometry.delivery);
		write = available;
		silenceFrames = available;
		updateRequired();
	}

	void process(const float* const* source, float* const* target, std::size_t width, std::size_t frames, bool sanitize)
	{
		for (std::size_t frame = 0; frame < frames; ++frame)
		{
			for (std::size_t channel = 0; channel < channels; ++channel)
			{
				const auto sample = channel < width ? source[channel][frame] : 0.0f;
				input[channel * DelayPitchGeometry::block + received] = sanitize && !std::isfinite(sample) ? 0.0f : sample;
			}
			if (++received == required) feed();
			for (std::size_t channel = 0; channel < width; ++channel)
				target[channel][frame] = silenceFrames == 0 && available != 0 ? queue[channel * capacity + read] : 0.0f;
			if (silenceFrames > 0) --silenceFrames;
			if (available == 0) continue;
			read = (read + 1) & (capacity - 1);
			--available;
		}
	}

private:
	void updateRequired()
	{
		required = static_cast<std::size_t>(std::clamp(groups.front()->getSamplesToNextHop(), 1, DelayPitchGeometry::block));
	}

	void feed()
	{
		for (std::size_t group = 0; group < groups.size(); ++group)
		{
			const auto channel = group * 2;
			const float* planes[] { input.data() + channel * DelayPitchGeometry::block,
				channel + 1 < channels ? input.data() + (channel + 1) * DelayPitchGeometry::block : nullptr };
			groups[group]->feedAudio(planes, static_cast<int>(received));
		}
		received = 0;
		const auto produced = groups.front()->getNumAvailableOutputSamples();
		for (int offset = 0; offset < produced;)
		{
			const auto count = std::min(DelayPitchGeometry::block, produced - offset);
			for (std::size_t group = 0; group < groups.size(); ++group)
			{
				const auto channel = group * 2;
				float* planes[] { extracted.data() + channel * DelayPitchGeometry::block,
					channel + 1 < channels ? extracted.data() + (channel + 1) * DelayPitchGeometry::block : nullptr };
				groups[group]->retrieveAudio(planes, count);
			}
			for (std::size_t channel = 0; channel < channels; ++channel)
				for (int frame = 0; frame < count; ++frame)
					queue[channel * capacity + ((write + static_cast<std::size_t>(offset + frame)) & (capacity - 1))]
						= extracted[channel * DelayPitchGeometry::block + static_cast<std::size_t>(frame)];
			offset += count;
		}
		write = (write + static_cast<std::size_t>(produced)) & (capacity - 1);
		available += static_cast<std::size_t>(produced);
		updateRequired();
	}

	DelayPitchGeometry geometry;
	std::size_t channels, capacity;
	std::vector<float> input, extracted, queue;
	std::vector<std::unique_ptr<staffpad::TimeAndPitch>> groups;
	std::size_t received = 0, required = 0, available = 0, read = 0, write = 0, silenceFrames = 0;
};
}
