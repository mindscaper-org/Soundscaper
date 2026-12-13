/* SPDX-License-Identifier: AGPL-3.0-only */

#ifndef SOUNDSCAPER_VAMP_PCM_BATCH_H
#define SOUNDSCAPER_VAMP_PCM_BATCH_H

#include <cstddef>
#include <vector>

namespace soundscaper::vamp::detail {

class VampPcmBatch {
public:
	VampPcmBatch(std::vector<std::vector<float>> &history, const float *const *planes,
		std::size_t frames, std::size_t blockSize, std::size_t maximumHistoryFrames)
		: buffers(history), input(history.front().empty() && frames >= blockSize ? planes : nullptr),
		inputFrames(frames), historyCapacity(maximumHistoryFrames)
	{
		if (input == nullptr) append(planes, 0u);
	}

	std::size_t availableFrames() const
	{
		return input == nullptr ? buffers.front().size() : inputFrames;
	}

	void firstWindow(const float **pointers) const
	{
		for (std::size_t channel = 0u; channel < buffers.size(); ++channel) {
			pointers[channel] = input == nullptr ? buffers[channel].data() : input[channel];
		}
	}

	void retainAfter(std::size_t consumed)
	{
		if (input != nullptr) {
			// Only PCM still needed by a later call outlives this input batch.
			if (consumed < inputFrames) append(input, consumed);
		} else {
			for (auto &buffer : buffers) buffer.erase(buffer.begin(), buffer.begin() + consumed);
		}
	}

private:
	void append(const float *const *planes, std::size_t offset)
	{
		// Only samples retained across batches need owned history storage.
		if (buffers.front().capacity() == 0u) {
			for (auto &buffer : buffers) buffer.reserve(historyCapacity);
		}
		for (std::size_t channel = 0u; channel < buffers.size(); ++channel) {
			auto &buffer = buffers[channel];
			buffer.insert(buffer.end(), planes[channel] + offset, planes[channel] + inputFrames);
		}
	}

	std::vector<std::vector<float>> &buffers;
	const float *const *const input;
	const std::size_t inputFrames;
	const std::size_t historyCapacity;
};

} // namespace soundscaper::vamp::detail

#endif
