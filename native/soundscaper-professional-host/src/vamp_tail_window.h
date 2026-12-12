/* SPDX-License-Identifier: AGPL-3.0-only */

#ifndef SOUNDSCAPER_VAMP_TAIL_WINDOW_H
#define SOUNDSCAPER_VAMP_TAIL_WINDOW_H

#include <algorithm>
#include <cstddef>
#include <vector>

namespace soundscaper::vamp::detail {

class VampTailWindow final {
public:
	VampTailWindow(std::size_t channelCount, std::size_t blockSize)
		: planes(channelCount), pointers(channelCount)
	{
		for (std::size_t channel = 0u; channel < channelCount; ++channel) {
			planes[channel].samples.resize(blockSize, 0.0F);
			pointers[channel] = planes[channel].samples.data();
		}
	}

	VampTailWindow(const VampTailWindow &) = delete;
	VampTailWindow &operator=(const VampTailWindow &) = delete;

	const float *const *load(const std::vector<std::vector<float>> &input, std::size_t consumed)
	{
		for (std::size_t channel = 0u; channel < planes.size(); ++channel) {
			auto &plane = planes[channel];
			const std::size_t copied = std::min(plane.samples.size(), input[channel].size() - consumed);
			const auto start = plane.samples.begin();
			std::copy_n(input[channel].begin() + consumed, copied, start);
			/* The suffix beyond the previous copied samples already contains zeros. */
			if (copied < plane.copied) {
				std::fill(start + copied, start + plane.copied, 0.0F);
			}
			plane.copied = copied;
		}
		return pointers.data();
	}

private:
	struct Plane {
		std::vector<float> samples;
		std::size_t copied = 0u;
	};
	std::vector<Plane> planes;
	std::vector<const float *> pointers;
};

} // namespace soundscaper::vamp::detail

#endif
