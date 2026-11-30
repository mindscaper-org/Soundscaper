// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "session_fir_equalizer.h"

#include <algorithm>
#include <string>

namespace soundscaper::tracktion_backend
{
struct FirCurvePoint
{
	double frequency, gain;
	bool operator==(const FirCurvePoint&) const = default;
};

extern "C" void soundscaper_tracktion_filter_curve_kernel(FirSpectrum*, decltype(FirDesign::spectrum)*,
	decltype(FirDesign::roots)*, double, std::size_t, const FirCurvePoint*, std::size_t, bool);

struct FilterCurveSettings
{
	std::size_t filterLength = 8191;
	bool linear = false;
	std::vector<FirCurvePoint> points;
	bool operator==(const FilterCurveSettings&) const = default;
};

struct FilterCurveEqInsert : FirRackInsert<FilterCurveSettings, FilterCurveEqInsert>
{
	static constexpr const char* xmlType = "soundscaperFilterCurveEq";
	static constexpr const char* effectType = "audacity-filter-curve-eq";
	static constexpr const char* name = "Filter Curve EQ";
	static constexpr const char* channelField = "soundscaperFilterChannels";

	template <typename Source>
	static Settings read(const Source& source)
	{
		const auto fields = [&] {
			if constexpr (std::is_same_v<Source, juce::DynamicObject>) return source.getProperties().size();
			else return source.getNumProperties();
		}();
		const auto count = rackSetting(source, "pointCount", 0, std::max(0, (fields - 3) / 2));
		const auto scale = rackSetting(source, "linearFrequencyScale", 0, 1);
		if (!source.hasProperty("pointCount") || !source.hasProperty("linearFrequencyScale")
			|| count != std::trunc(count) || scale != std::trunc(scale)) throw std::invalid_argument("Invalid Filter Curve EQ geometry");
		const auto points = static_cast<std::size_t>(count);
		if constexpr (std::is_same_v<Source, juce::DynamicObject>)
			if (static_cast<std::size_t>(fields) != points * 2 + 3) throw std::invalid_argument("Invalid Filter Curve EQ settings");
		Settings result { readFirLength(source), scale == 1, {} };
		result.points.reserve(points);
		for (std::size_t index = 0; index < points; ++index)
		{
			const auto suffix = std::to_string(index);
			const auto frequencyField = "frequency" + suffix, gainField = "gain" + suffix;
			if (!source.hasProperty(frequencyField.c_str()) || !source.hasProperty(gainField.c_str()))
				throw std::invalid_argument("Filter Curve EQ point is missing");
			const auto frequency = rackSetting(source, frequencyField.c_str(), 0, 24'000);
			const auto gain = rackSetting(source, gainField.c_str(), -120, 60);
			if (!result.points.empty() && frequency <= result.points.back().frequency)
				throw std::invalid_argument("Filter Curve EQ points must be sorted and unique");
			result.points.push_back({ frequency, gain });
		}
		return result;
	}

	static void fillKernel(FirSpectrum* response, FirDesign& workspace, double rate, const Settings& values)
	{
		soundscaper_tracktion_filter_curve_kernel(response, &workspace.spectrum, &workspace.roots,
			rate, values.filterLength, values.points.data(), values.points.size(), values.linear);
	}
};
}
