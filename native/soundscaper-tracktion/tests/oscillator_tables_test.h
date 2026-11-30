// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "session_test_support.h"

#include <tracktion_engine/tracktion_engine.h>

namespace soundscaper::tracktion_backend::test
{
inline void verifyOscillatorTableHarmonics()
{
	constexpr float pi = juce::MathConstants<float>::pi;
	for (const auto rate : {8'000.0, 44'100.0, 48'000.0, 192'000.0})
	{
		const auto tables = tracktion::engine::BandlimitedWaveLookupTables::getLookupTables(rate);
		const auto step = static_cast<float>(tables->tablePerNumNotes);
		for (int band = 0; band < tables->sawUpFunctions.size(); ++band)
		{
			const auto note = step * float(band + 1) + 0.5f;
			const auto frequency = 440.0f * std::pow(2.0f, (note - 69) / 12.0f);
			for (int sample : {0, 1, 37, 511, 769, 1022, 1023})
			{
				const auto phase = float(sample) / 1023.0f;
				float triangle = 0.0f, saw = 0.0f;
				for (int harmonic = 1; frequency * float(harmonic) < rate / 2; ++harmonic)
				{
					const auto term = std::sin(float(harmonic) * (phase * 2 * pi));
					saw += (harmonic % 2 == 0 ? term : -term) / float(harmonic);
					if (harmonic % 2 != 0)
						triangle += std::pow(-1.0f, (float(harmonic) - 1.0f) / 2.0f) / float(harmonic * harmonic) * term;
				}
				const auto matches = [phase](const auto* table, float expected) {
					return std::abs((*table)[phase] - expected) <= 1.0e-6f;
				};
				require(matches(tables->triangleFunctions[band], 8.0f / (pi * pi) * triangle), "triangle harmonics match the Tracktion oscillator");
				require(matches(tables->sawUpFunctions[band], -2.0f / pi * saw), "rising saw harmonics match the Tracktion oscillator");
				require(matches(tables->sawDownFunctions[band], 2.0f / pi * saw), "falling saw harmonics match the Tracktion oscillator");
			}
		}
	}
}
}
