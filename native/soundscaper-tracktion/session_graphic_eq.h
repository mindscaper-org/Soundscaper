// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "session_fir_equalizer.h"

namespace soundscaper::tracktion_backend
{
using GraphicEqBands = std::array<double, 31>;
extern "C" void soundscaper_tracktion_graphic_eq_kernel(FirSpectrum*, decltype(FirDesign::spectrum)*,
	decltype(FirDesign::roots)*, double, std::size_t, const GraphicEqBands*, std::size_t);

struct GraphicEqSettings
{
	std::size_t filterLength = 8191, interpolation = 0;
	GraphicEqBands bands {};
	bool operator==(const GraphicEqSettings&) const = default;
};

struct GraphicEqInsert : FirRackInsert<GraphicEqSettings, GraphicEqInsert>
{
	static constexpr const char* xmlType = "soundscaperGraphicEq";
	static constexpr const char* effectType = "audacity-graphic-eq";
	static constexpr const char* name = "Graphic EQ";
	static constexpr const char* channelField = "soundscaperFilterChannels";
	static constexpr int fields = 33;

	template <typename Source>
	static Settings read(const Source& source)
	{
		const auto length = readFirLength(source);
		const auto interpolation = rackSetting(source, "interpolation", 0, 2);
		if (!source.hasProperty("interpolation") || interpolation != std::trunc(interpolation))
			throw std::invalid_argument("Invalid Graphic EQ geometry");
		Settings result { length, static_cast<std::size_t>(interpolation), {} };
		for (std::size_t index = 0; index < result.bands.size(); ++index)
		{
			const char field[] { 'b', 'a', 'n', 'd', static_cast<char>('0' + index / 10), static_cast<char>('0' + index % 10), '\0' };
			if (!source.hasProperty(field)) throw std::invalid_argument("Graphic EQ band is missing");
			result.bands[index] = rackSetting(source, field, -20, 20);
		}
		return result;
	}

	static void fillKernel(FirSpectrum* response, FirDesign& workspace, double rate, const Settings& values)
	{
		soundscaper_tracktion_graphic_eq_kernel(response, &workspace.spectrum, &workspace.roots,
			rate, values.filterLength, &values.bands, values.interpolation);
	}
};
}
