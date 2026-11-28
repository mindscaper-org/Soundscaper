// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "session.h"

#include <juce_core/juce_core.h>

#include <charconv>
#include <cmath>
#include <cstdint>
#include <initializer_list>
#include <limits>
#include <stdexcept>

namespace soundscaper::tracktion_backend::peer_request
{
inline constexpr auto maxJsInteger = 9007199254740991ll;

inline void requireFields(const juce::DynamicObject& request, std::initializer_list<const char*> fields)
{
	if (request.getProperties().size() != static_cast<int>(fields.size() + 1))
		throw std::invalid_argument("The Tracktion command has an unexpected shape");
	for (const auto* field : fields)
		if (!request.hasProperty(field))
			throw std::invalid_argument("The Tracktion command is missing a field");
}

inline std::int64_t boundedInteger(const juce::DynamicObject& request, const char* field)
{
	const auto& value = request.getProperty(field);
	const auto parsed = static_cast<juce::int64>(value);
	if ((!value.isInt() && !value.isInt64()) || parsed < 0 || parsed > maxJsInteger)
		throw std::invalid_argument("The Tracktion command requires a nonnegative safe integer");
	return parsed;
}

inline size_t arrayIndex(const juce::DynamicObject& request, const char* field)
{
	const auto index = static_cast<std::uint64_t>(boundedInteger(request, field));
	if (index > std::numeric_limits<size_t>::max())
		throw std::invalid_argument("The Tracktion index is out of range");
	return static_cast<size_t>(index);
}

inline float mixerValue(const juce::DynamicObject& request, const char* field, double low, double high)
{
	const auto& value = request.getProperty(field);
	const auto number = static_cast<double>(value);
	if ((!value.isDouble() && !value.isInt() && !value.isInt64()) || !std::isfinite(number) || number < low || number > high)
		throw std::invalid_argument("The Tracktion mixer value is out of range");
	return static_cast<float>(number);
}

inline PlaybackBand playbackBand(const juce::DynamicObject& request)
{
	auto* band = request.getProperty("frequency").getDynamicObject();
	if (!band || band->getProperties().size() != 2)
		throw std::invalid_argument("The Tracktion playback frequency range is invalid");
	const auto frequency = [&](const char* field)
	{
		const auto& value = band->getProperty(field);
		const auto number = static_cast<double>(value);
		if ((!value.isDouble() && !value.isInt() && !value.isInt64()) || !std::isfinite(number) || number < 0 || number > 96'000)
			throw std::invalid_argument("The Tracktion playback frequency range is invalid");
		return number;
	};
	const PlaybackBand result{frequency("minimumFrequency"), frequency("maximumFrequency")};
	if (result.maximumFrequency <= result.minimumFrequency)
		throw std::invalid_argument("The Tracktion playback frequency range is empty");
	return result;
}

inline juce::String text(const juce::DynamicObject& request, const char* field, int maxBytes)
{
	const auto& value = request.getProperty(field);
	const auto parsed = value.toString();
	if (!value.isString() || parsed.isEmpty() || parsed.getNumBytesAsUTF8() > static_cast<size_t>(maxBytes))
		throw std::invalid_argument("The Tracktion command contains invalid text");
	return parsed;
}

inline std::uint64_t itemId(const juce::DynamicObject& request, const char* field)
{
	const auto value = text(request, field, 20).toStdString();
	std::uint64_t id = 0;
	const auto end = value.data() + value.size();
	const auto parsed = std::from_chars(value.data(), end, id);
	if (parsed.ec != std::errc() || parsed.ptr != end || id == 0 || value.front() == '0')
		throw std::invalid_argument("The Tracktion command contains an invalid item ID");
	return id;
}
}
