// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

namespace
{
ChannelMap soundscaperDiscreteMap (int input, int output)
{
    auto map = ChannelMap::identity (std::min (input, output));
    if (input < output)
        map.entries.push_back ({ 0, output - 1, 0.0f });
    return map;
}

ChannelMap soundscaperSpeakerMap (int input, int output)
{
    // Web Audio 1.0 speaker interpretation (§4.4–4.5). Any other width
    // uses discrete interpretation. LFE contributes only to an LFE output.
    constexpr auto surround = 0.7071067811865475f;
    const auto weighted = [] (std::initializer_list<ChannelMap::Entry> entries)
    {
        ChannelMap map;
        map.entries = entries;
        return map;
    };
    if (input == 1 && output == 2)
        return ChannelMap::monoToStereo();
    if (input == 2 && output == 1)
        return ChannelMap::stereoToMono();
    if (input == 1 && output == 4)
        return weighted ({ { 0, 0 }, { 0, 1 }, { 0, 3, 0.0f } });
    if (input == 1 && output == 6)
        return weighted ({ { 0, 2 }, { 0, 5, 0.0f } });
    if (input == 4 && output == 6)
        return weighted ({ { 0, 0 }, { 1, 1 }, { 2, 4 }, { 3, 5 } });
    if (input == 4 && output == 1)
        return weighted ({ { 0, 0, 0.25f }, { 1, 0, 0.25f }, { 2, 0, 0.25f }, { 3, 0, 0.25f } });
    if (input == 4 && output == 2)
        return weighted ({ { 0, 0, 0.5f }, { 2, 0, 0.5f }, { 1, 1, 0.5f }, { 3, 1, 0.5f } });
    if (input == 6 && output == 1)
        return weighted ({ { 0, 0, surround }, { 1, 0, surround }, { 2, 0 }, { 4, 0, 0.5f }, { 5, 0, 0.5f } });
    if (input == 6 && output == 2)
        return weighted ({ { 0, 0 }, { 2, 0, surround }, { 4, 0, surround },
                           { 1, 1 }, { 2, 1, surround }, { 5, 1, surround } });
    if (input == 6 && output == 4)
        return weighted ({ { 0, 0 }, { 2, 0, surround }, { 1, 1 }, { 2, 1, surround }, { 4, 2 }, { 5, 3 } });

    return soundscaperDiscreteMap (input, output);
}

std::optional<ChannelMap> readSoundscaperSpeakerMap (const juce::var& value, bool discrete = false)
{
    const auto layout = value.toString();
    const auto input = layout.getIntValue();
    const auto output = layout.fromFirstOccurrenceOf (":", false, false).getIntValue();
    if (input < 1 || input > 32 || output < 1 || output > 32 || input == output
        || layout != juce::String (input) + ":" + juce::String (output))
        return {};
    return discrete ? soundscaperDiscreteMap (input, output) : soundscaperSpeakerMap (input, output);
}

std::unique_ptr<graph::Node> soundscaperMixSpeakers (std::unique_ptr<graph::Node> node, const juce::var& value,
                                                   bool discrete = false)
{
    if (auto map = readSoundscaperSpeakerMap (value, discrete))
        return std::make_unique<ChannelRemappingNode> (std::move (node), std::move (*map));
    return node;
}
}
