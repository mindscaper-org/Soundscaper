// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "../../plugins/internal/soundscaper_curve.inc"

namespace
{
tracktion::graph::GainNode::SoundscaperBlockGain soundscaperRoutingGain (const juce::ValueTree& node,
    Edit& edit, tracktion::graph::PlayHeadState& clock, double sampleRate, bool forRendering)
{
    auto points = readSoundscaperFaderCurve (node.getChildWithName ("SOUNDSCAPERGAIN"), 0.0, 4.0);
    if (points.empty())
        return {};

    const auto edgeId = node.getProperty ("soundscaperEdgeId").toString();
    auto control = ! forRendering && edgeId.isNotEmpty() ? edit.soundscaperRoutingPreview (edgeId) : nullptr;
    const auto previewFrames = static_cast<uint32_t> (sampleRate * 0.015);
    return [points = std::move (points), control = std::move (control), ramp = SoundscaperFaderPreview {},
            &clock, sampleRate, previewFrames]
        (choc::buffer::ChannelArrayView<float> audio, juce::Range<int64_t> frames, float gain, int latencySamples) mutable
    {
        if (gain == 0.0f)
        {
            audio.clear();
            return;
        }

        const auto timelineFrame = clock.playHead.referenceSamplePositionToTimelinePosition (frames.getStart());
        const auto time = double (timelineFrame - latencySamples) / sampleRate;
        const auto preview = control ? control->load (std::memory_order_relaxed) : -1.0f;
        const auto rampActive = preview >= 0.0f || ramp.weight > 0.0f;
        auto channelRamp = ramp;
        for (choc::buffer::ChannelCount channel = 0; channel < audio.getNumChannels(); ++channel)
        {
            channelRamp = ramp;
            soundscaper_tracktion_apply_gain_curve (audio.getIterator (channel).sample, audio.getNumFrames(), points.data(),
                points.size(), time, 1.0 / sampleRate, gain, preview, previewFrames, rampActive ? &channelRamp : nullptr);
        }
        ramp = channelRamp;
    };
}
}
