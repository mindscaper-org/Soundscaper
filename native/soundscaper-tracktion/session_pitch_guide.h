// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "session_rack_settings.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <iterator>
#include <limits>
#include <memory>
#include <optional>
#include <vector>

namespace soundscaper::tracktion_backend
{
class PitchGuide
{
	struct Interval { std::uint64_t start, end; };
public:
	static std::shared_ptr<const PitchGuide> read(const juce::ValueTree& source)
	{
		if (!source.hasProperty("soundscaperPitchGuideRate")) return {};
		auto guide = std::make_shared<PitchGuide>();
		guide->rate = rackSetting(source, "soundscaperPitchGuideRate", 8000, 192000);
		const auto encoded = source.getProperty("soundscaperPitchGuide").toString();
		constexpr std::size_t record = sizeof(std::uint64_t) * 2 + 1;
		constexpr std::size_t maximum = 200'000;
		juce::MemoryOutputStream bytes;
		if (static_cast<std::size_t>(encoded.length()) > ((maximum * record + 2) / 3) * 4
			|| !juce::Base64::convertFromBase64(bytes, encoded) || bytes.getDataSize() % record != 0
			|| bytes.getDataSize() / record > maximum)
			throw std::invalid_argument("The Automatic pitch correction guide is invalid");
		const auto* data = static_cast<const std::uint8_t*>(bytes.getData());
		for (std::size_t offset = 0; offset < bytes.getDataSize(); offset += record)
		{
			const auto start = juce::ByteOrder::littleEndianInt64(data + offset);
			const auto end = juce::ByteOrder::littleEndianInt64(data + offset + sizeof(std::uint64_t));
			const auto pitch = data[offset + record - 1];
			if (pitch > 127 || start >= end || end > 9'007'199'254'740'991ULL)
				throw std::invalid_argument("An Automatic pitch correction guide note is invalid");
			guide->keys[pitch].push_back({ start, end });
		}
		for (auto& key : guide->keys) merge(key);
		return guide;
	}

	std::optional<double> nearest(double seconds, double midi) const
	{
		const auto frame = seconds * rate;
		if (frame < 0) return {};
		std::optional<double> pitch;
		auto best = std::numeric_limits<double>::infinity();
		for (std::size_t key = 0; key < keys.size(); ++key)
		{
			const auto distance = std::abs(static_cast<double>(key) - midi);
			if (distance >= best || keys[key].empty()) continue;
			const auto& intervals = keys[key];
			const auto next = std::upper_bound(intervals.begin(), intervals.end(), frame,
				[](double at, const Interval& interval) { return at < static_cast<double>(interval.start); });
			if (next != intervals.begin() && frame < static_cast<double>(std::prev(next)->end))
			{
				best = distance;
				pitch = static_cast<double>(key);
			}
		}
		return pitch;
	}

private:
	static void merge(std::vector<Interval>& key)
	{
		std::sort(key.begin(), key.end(), [](const Interval& a, const Interval& b) { return a.start < b.start; });
		std::size_t count = 0;
		for (const auto entry : key)
		{
			if (count != 0 && key[count - 1].end >= entry.start) key[count - 1].end = std::max(key[count - 1].end, entry.end);
			else key[count++] = entry;
		}
		key.resize(count);
	}

	double rate = 48000;
	std::array<std::vector<Interval>, 128> keys;
};
}
