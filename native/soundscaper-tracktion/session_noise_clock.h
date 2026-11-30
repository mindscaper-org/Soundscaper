// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <vector>

namespace soundscaper::tracktion_backend
{
struct NoiseClockGeometry
{
	std::size_t reserve, latency;
	double phase;
};

inline constexpr std::size_t noiseSincRadius = 24;

inline NoiseClockGeometry noiseClockGeometry(double rate, double profileRate, std::size_t profileLatency)
{
	if (rate == profileRate) return { 0, profileLatency, 0.0 };
	const auto ratio = rate / profileRate;
	const auto reserve = static_cast<std::size_t>(std::ceil(noiseSincRadius + (noiseSincRadius + 1) * ratio)) + 2;
	const auto converted = static_cast<std::size_t>(std::floor(profileLatency * ratio));
	return { reserve, reserve + converted, std::max(0.0, static_cast<double>(profileLatency) - converted / ratio) };
}

extern "C" void soundscaper_tracktion_make_sinc_kernel(float*, double);
extern "C" void soundscaper_tracktion_sinc_ring(float*, const float*, std::size_t, std::size_t, double, const float*);

class NoiseSincStream
{
public:
	void prepare(double inputRate, double outputRate, double phase, std::size_t width)
	{
		step = inputRate / outputRate;
		initialPosition = phase;
		channels = width;
		kernel.resize(1025 * 2 * noiseSincRadius);
		ring.resize(channels * capacity);
		soundscaper_tracktion_make_sinc_kernel(kernel.data(), std::min(1.0, outputRate / inputRate) * .94);
		reset();
	}
	void reset() { written = 0; position = initialPosition; }
	void push(const float* samples)
	{
		for (std::size_t channel = 0; channel < channels; ++channel)
			ring[channel * capacity + (written & (capacity - 1))] = samples[channel];
		++written;
	}
	bool ready() const { return written > noiseSincRadius && position < static_cast<double>(written - noiseSincRadius); }
	void read(float* samples)
	{
		soundscaper_tracktion_sinc_ring(samples, ring.data(), capacity, channels, position, kernel.data());
		position += step;
	}

private:
	static constexpr std::size_t capacity = 128;
	std::vector<float> ring, kernel;
	std::size_t channels = 0, written = 0;
	double position = 0, step = 0, initialPosition = 0;
};

class NoiseProfileClock
{
public:
	void prepare(double rate, double profileRate, std::size_t profileLatency, std::size_t width)
	{
		spec = noiseClockGeometry(rate, profileRate, profileLatency);
		channels = width;
		if (!active()) return;
		input.prepare(rate, profileRate, 0, width);
		output.prepare(profileRate, rate, spec.phase, width);
		outCapacity = std::bit_ceil(spec.reserve + 1);
		converted.resize(channels * outCapacity);
		dry.resize(channels * spec.latency);
	}
	bool active() const { return spec.reserve != 0; }
	void reset()
	{
		input.reset();
		output.reset();
		written = 0;
		processed = 0;
		dryCursor = 0;
	}

	template <typename Reduce>
	void process(float* const* planes, std::size_t width, std::size_t start, std::size_t frames, bool residue, Reduce reduce)
	{
		std::array<float, 32> samples {}, profileSamples {}, result {};
		for (std::size_t frame = start; frame < start + frames; ++frame)
		{
			for (std::size_t channel = 0; channel < width; ++channel)
			{
				const auto value = planes[channel][frame];
				samples[channel] = std::isfinite(value) ? value : 0.f;
			}
			input.push(samples.data());
			while (input.ready())
			{
				input.read(profileSamples.data());
				for (std::size_t channel = 0; channel < channels; ++channel) reduce(channel, &profileSamples[channel], 1, true);
				output.push(profileSamples.data());
				while (output.ready())
				{
					output.read(result.data());
					for (std::size_t channel = 0; channel < channels; ++channel)
						converted[channel * outCapacity + (processed & (outCapacity - 1))] = result[channel];
					++processed;
				}
			}
			const auto available = written >= spec.reserve && written - spec.reserve < processed;
			for (std::size_t channel = 0; channel < width; ++channel)
			{
				const auto removed = available ? converted[channel * outCapacity + ((written - spec.reserve) & (outCapacity - 1))] : 0.f;
				auto& delayed = dry[channel * spec.latency + dryCursor];
				const auto original = written >= spec.latency ? delayed : 0.f;
				delayed = samples[channel];
				planes[channel][frame] = residue ? removed : original - removed;
			}
			++written;
			if (++dryCursor == spec.latency) dryCursor = 0;
		}
	}

private:
	NoiseClockGeometry spec {};
	NoiseSincStream input, output;
	std::vector<float> converted, dry;
	std::size_t channels = 0, written = 0, processed = 0, outCapacity = 0, dryCursor = 0;
};
}
