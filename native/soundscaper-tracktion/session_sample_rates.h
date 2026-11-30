// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

namespace soundscaper::tracktion_backend
{
constexpr int maximumPcmSampleRate = 768000;

// Match the Soundscaper document clock. Hosted and physical devices admit their own formats.
constexpr bool isProjectSampleRate(double rate)
{
	return rate >= 8000 && rate <= maximumPcmSampleRate;
}

constexpr bool isPcmSourceSampleRate(double rate)
{
	return rate >= 1 && rate <= maximumPcmSampleRate;
}
}
