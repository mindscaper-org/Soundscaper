// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

namespace
{
std::vector<SoundscaperFaderPoint> readSoundscaperFaderCurve (const juce::ValueTree& node, double minimum, double maximum,
                                                           std::optional<int> pointLimit = 16384)
{
    const auto count = node.getNumChildren();
    if (count < 1 || (pointLimit && count > *pointLimit))
        return {};

    std::vector<SoundscaperFaderPoint> points;
    points.reserve (size_t (count));
    for (const auto& child : node)
    {
        const auto time = static_cast<double> (child.getProperty ("time", -1.0));
        const auto value = static_cast<double> (child.getProperty ("value", std::numeric_limits<double>::quiet_NaN()));
        if (! (time >= 0.0 && time <= 48.0 * 3600.0 && value >= minimum && value <= maximum)
            || (! points.empty() && time < points.back().time))
            return {};
        points.push_back ({ time, static_cast<float> (value), static_cast<bool> (child["linear"]) ? 1u : 0u });
    }
    return points;
}
}
