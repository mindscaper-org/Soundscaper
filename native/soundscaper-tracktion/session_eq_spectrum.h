// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include <juce_dsp/juce_dsp.h>

namespace soundscaper::tracktion_backend
{
class EqSpectrum
{
public:
	static constexpr int size = 4096;

	explicit EqSpectrum(int channels) : history(channels * 2, size)
	{
		history.clear();
	}

	// The caller holds its spectrum lock. Input and output share the same clock.
	void capture(const juce::AudioBuffer<float>& buffer, int width, int start, int frames, bool output)
	{
		for (int channel = 0; channel < width; ++channel)
		{
			auto* plane = history.getWritePointer(channel + (output ? history.getNumChannels() / 2 : 0));
			const auto* samples = buffer.getReadPointer(channel, start);
			for (int frame = 0; frame < frames; ++frame)
				plane[(cursor + frame) & (size - 1)] = samples[frame];
		}
		if (output)
		{
			lastWidth = width;
			cursor = (cursor + frames) & (size - 1);
			written = std::min(size, written + frames);
		}
	}

	int copyTo(juce::AudioBuffer<float>& snapshot) const
	{
		if (written < size) return 0;
		const auto channels = history.getNumChannels() / 2;
		for (int plane = 0; plane < lastWidth * 2; ++plane)
		{
			const auto* data = history.getReadPointer(plane % lastWidth + (plane >= lastWidth ? channels : 0));
			snapshot.copyFrom(plane, 0, data + cursor, size - cursor);
			snapshot.copyFrom(plane, size - cursor, data, cursor);
		}
		return lastWidth;
	}

	void reset() { cursor = written = lastWidth = 0; }

private:
	juce::AudioBuffer<float> history;
	int cursor = 0, written = 0, lastWidth = 0;
};

inline juce::String encodeEqSpectrum(juce::AudioBuffer<float>& snapshot, int width)
{
	constexpr auto size = EqSpectrum::size;
	constexpr auto bins = size / 2;
	std::array<float, size * 2> data{};
	std::array<float, size> window{};
	std::array<float, size> levels{};
	const juce::dsp::FFT fft (12);
	for (int frame = 0; frame < size; ++frame)
	{
		const auto phase = 2 * juce::MathConstants<double>::pi * frame / size;
		window[static_cast<size_t>(frame)] = static_cast<float>(.42 - .5 * std::cos(phase) + .08 * std::cos(2 * phase));
	}
	for (int plane = 0; plane < width * 2; ++plane)
	{
		const auto* samples = snapshot.getReadPointer(plane);
		for (int frame = 0; frame < size; ++frame)
			data[static_cast<size_t>(frame)] = samples[frame] * window[static_cast<size_t>(frame)];
		fft.performFrequencyOnlyForwardTransform(data.data(), true);
		auto* side = levels.data() + (plane / width) * bins;
		for (int bin = 0; bin < bins; ++bin)
			side[bin] += data[static_cast<size_t>(bin)] * data[static_cast<size_t>(bin)] / (size * size * width);
	}
	for (auto& bin : levels) bin = 10.0f * std::log10(std::max(1.0e-12f, bin));
	return juce::Base64::toBase64(levels.data(), levels.size() * sizeof(float));
}
}
