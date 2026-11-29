// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "../../plugins/internal/soundscaper_curve.inc"

namespace
{
tracktion::graph::GainNode::SoundscaperBlockGain soundscaperRoutingGain (const juce::ValueTree& node,
    tracktion::graph::PlayHeadState& clock, double sampleRate)
{
    auto points = readSoundscaperFaderCurve (node.getChildWithName ("SOUNDSCAPERGAIN"), 0.0, 4.0);
    if (points.empty())
        return {};

    return [points = std::move (points), &clock, sampleRate]
        (choc::buffer::ChannelArrayView<float> audio, juce::Range<int64_t> frames, float gain, int latencySamples)
    {
        if (gain == 0.0f)
        {
            audio.clear();
            return;
        }

        const auto timelineFrame = clock.playHead.referenceSamplePositionToTimelinePosition (frames.getStart());
        const auto time = double (timelineFrame - latencySamples) / sampleRate;
        for (choc::buffer::ChannelCount channel = 0; channel < audio.getNumChannels(); ++channel)
        {
            soundscaper_tracktion_apply_gain_curve (audio.getIterator (channel).sample, audio.getNumFrames(), points.data(),
                points.size(), time, 1.0 / sampleRate, gain);
        }
    };
}
}
