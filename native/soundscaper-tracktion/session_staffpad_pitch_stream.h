// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "session_staffpad_pitch.h"

#include <algorithm>
#include <bit>
#include <cmath>
#include <cstddef>
#include <memory>
#include <vector>

namespace soundscaper::tracktion_backend
{
/** A StaffPad stream whose input and output clocks are independent of Tracktion's block geometry. */
class StaffPadPitchStream
{
public:
	static constexpr int maximumBlock = 1024;
	struct Geometry
	{
		int fft, delivery;
		double ratio = 1;
		int fixedFeed = 0, formantRate = 0;
	};

	StaffPadPitchStream(Geometry spec, std::size_t width)
		: geometry(spec), channels(width), capacity(std::bit_ceil(static_cast<std::size_t>(2 * (spec.fft + spec.delivery)))),
		  input(channels * maximumBlock), extracted(channels * maximumBlock), queue(channels * capacity)
	{
		for (std::size_t channel = 0; channel < channels; channel += 2)
			groups.push_back(createStaffPadPitchProcessor(geometry.fft,
				static_cast<int>(std::min<std::size_t>(2, channels - channel)), maximumBlock, geometry.formantRate));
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
				input[channel * maximumBlock + received] = sanitize && !std::isfinite(sample) ? 0.0f : sample;
			}
			if (++received == required) feed(geometry.ratio);
			for (std::size_t channel = 0; channel < width; ++channel)
				target[channel][frame] = sampleAt(channel);
			advanceOutput();
		}
	}

	void processFrame(const float* source, float* target, double ratio)
	{
		for (std::size_t channel = 0; channel < channels; ++channel)
			input[channel * maximumBlock + received] = source[channel];
		if (++received == required) feed(ratio);
		for (std::size_t channel = 0; channel < channels; ++channel)
			target[channel] = sampleAt(channel);
		advanceOutput();
	}

private:
	float sampleAt(std::size_t channel) const
	{
		return silenceFrames == 0 && available != 0 ? queue[channel * capacity + read] : 0.0f;
	}

	void advanceOutput()
	{
		if (silenceFrames > 0) --silenceFrames;
		if (available == 0) return;
		read = (read + 1) & (capacity - 1);
		--available;
	}

	void updateRequired()
	{
		required = static_cast<std::size_t>(geometry.fixedFeed != 0 ? geometry.fixedFeed
			: std::clamp(groups.front()->getSamplesToNextHop(), 1, maximumBlock));
	}

	void feed(double ratio)
	{
		for (std::size_t group = 0; group < groups.size(); ++group)
		{
			const auto channel = group * 2;
			const float* planes[] { input.data() + channel * maximumBlock,
				channel + 1 < channels ? input.data() + (channel + 1) * maximumBlock : nullptr };
			if (geometry.fixedFeed != 0) groups[group]->setTimeStretchAndPitchFactor(1, ratio);
			groups[group]->feedAudio(planes, static_cast<int>(received));
		}
		received = 0;
		const auto produced = groups.front()->getNumAvailableOutputSamples();
		for (int offset = 0; offset < produced;)
		{
			const auto count = std::min(maximumBlock, produced - offset);
			for (std::size_t group = 0; group < groups.size(); ++group)
			{
				const auto channel = group * 2;
				float* planes[] { extracted.data() + channel * maximumBlock,
					channel + 1 < channels ? extracted.data() + (channel + 1) * maximumBlock : nullptr };
				groups[group]->retrieveAudio(planes, count);
			}
			for (std::size_t channel = 0; channel < channels; ++channel)
				for (int frame = 0; frame < count; ++frame)
					queue[channel * capacity + ((write + static_cast<std::size_t>(offset + frame)) & (capacity - 1))]
						= extracted[channel * maximumBlock + static_cast<std::size_t>(frame)];
			offset += count;
		}
		write = (write + static_cast<std::size_t>(produced)) & (capacity - 1);
		available += static_cast<std::size_t>(produced);
		updateRequired();
	}

	Geometry geometry;
	std::size_t channels, capacity;
	std::vector<float> input, extracted, queue;
	std::vector<std::unique_ptr<staffpad::TimeAndPitch>> groups;
	std::size_t received = 0, required = 0, available = 0, read = 0, write = 0, silenceFrames = 0;
};
}
