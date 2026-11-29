// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "../../plugins/internal/soundscaper_curve.inc"

namespace
{
tracktion::graph::GainNode::SoundscaperBlockGain soundscaperBlockGain (std::vector<SoundscaperFaderPoint> points,
    tracktion::graph::PlayHeadState& clock, double sampleRate, double origin, std::shared_ptr<std::atomic<float>> control = {}, uint32_t monoRoute = 0)
{
    if (points.empty() && monoRoute == 0)
        return {};

    const auto previewFrames = static_cast<uint32_t> (sampleRate * 0.015);
    return [points = std::move (points), control = std::move (control), ramp = SoundscaperFaderPreview {},
            &clock, sampleRate, previewFrames, origin, monoRoute]
        (choc::buffer::ChannelArrayView<float> audio, juce::Range<int64_t> frames, float gain, int latencySamples) mutable
    {
        if (gain == 0.0f || monoRoute == 4)
        {
            audio.clear();
            return;
        }

        if (monoRoute != 0 && audio.getNumChannels() == 2)
            soundscaper_tracktion_route_mono (audio.getIterator (0).sample, audio.getIterator (1).sample,
                                             audio.getNumFrames(), monoRoute);
        if (points.empty() && gain == 1.0f)
            return;

        const auto timelineFrame = clock.playHead.referenceSamplePositionToTimelinePosition (frames.getStart());
        const auto time = double (timelineFrame - latencySamples) / sampleRate - origin;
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

tracktion::graph::GainNode::SoundscaperBlockGain soundscaperRoutingGain (const juce::ValueTree& node,
    Edit& edit, tracktion::graph::PlayHeadState& clock, double sampleRate, bool forRendering)
{
    auto points = readSoundscaperFaderCurve (node.getChildWithName ("SOUNDSCAPERGAIN"), 0.0, 4.0);
    const auto mode = node.getProperty ("soundscaperMonoRoute").toString();
    const auto monoRoute = mode == "fold" ? 1u : mode == "left" ? 2u : mode == "right" ? 3u : mode == "silence" ? 4u : 0u;
    if (points.empty() && monoRoute == 0)
        return {};

    const auto edgeId = node.getProperty ("soundscaperEdgeId").toString();
    auto control = ! forRendering && edgeId.isNotEmpty() ? edit.soundscaperRoutingPreview (edgeId) : nullptr;
    return soundscaperBlockGain (std::move (points), clock, sampleRate, 0.0, std::move (control), monoRoute);
}

std::unique_ptr<graph::Node> soundscaperApplyClipGain (const Clip& clip, EditTimeRange clipRange,
    std::unique_ptr<graph::Node> node, const CreateNodeParams& params)
{
    const auto state = clip.state.getChildWithName ("SOUNDSCAPERCLIPGAIN");
    if (! state.isValid())
        return node;

    const auto sourceOffset = static_cast<double> (state.getProperty ("sourceOffset", -1.0));
    const auto gain = static_cast<double> (state.getProperty ("multiplier", 1.0));
    if (! std::isfinite (sourceOffset) || sourceOffset < 0.0 || ! std::isfinite (gain) || gain < 0.0 || gain > 16.0)
        return node;

    // Trims change the current offset and splits copy the authored source offset.
    // Ripple moves change the media origin by the same amount as the kept audio.
    const auto clipStart = toTime (clipRange, clip.edit.tempoSequence).getStart();
    const auto origin = (clipStart - clip.getPosition().offset).inSeconds() + sourceOffset;
    // The full Edit byte limit bounds clip envelopes, which have no point-count
    // limit in the authored document.
    auto points = readSoundscaperFaderCurve (state, 0.0, 16.0, std::nullopt);
    if (gain == 1.0 && points.empty())
        return node;

    auto processor = std::make_unique<graph::GainNode> (std::move (node), [gain] { return static_cast<float> (gain); });
    processor->setSoundscaperBlockGain (soundscaperBlockGain (std::move (points), params.processState.playHeadState,
                                                            params.sampleRate, origin));
    return processor;
}
}
