// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "../../plugins/internal/soundscaper_curve.inc"
#include "soundscaper_speaker_mixing.inc"

namespace
{
struct SoundscaperChannelMap
{
    int32_t left, right;
};

std::optional<SoundscaperChannelMap> readSoundscaperChannelMap (const juce::ValueTree& node)
{
    const auto map = node.getProperty ("soundscaperChannelMap").toString();
    if (map.length() == 2)
    {
        const juce::String sources ("F-LR");
        const auto left = sources.indexOfChar (map[0]);
        const auto right = sources.indexOfChar (map[1]);
        if (left >= 0 && right >= 0)
            return SoundscaperChannelMap { left - 2, right - 2 };
    }

    // Native Edits saved by earlier peers use one mono source for both channels.
    const auto mono = node.getProperty ("soundscaperMonoRoute").toString();
    if (mono == "fold") return SoundscaperChannelMap { -2, -2 };
    if (mono == "left") return SoundscaperChannelMap { 0, 0 };
    if (mono == "right") return SoundscaperChannelMap { 1, 1 };
    if (mono == "silence") return SoundscaperChannelMap { -1, -1 };
    return {};
}

std::unique_ptr<graph::Node> soundscaperRemapRackChannels (std::unique_ptr<graph::Node> node, const juce::var& value)
{
    const auto layout = value.toString();
    ChannelMap map;
    if (layout == "F")
        map = ChannelMap::stereoToMono();
    else if (layout == "L")
        map = ChannelMap::identity (1);
    else if (layout == "LL")
        map = ChannelMap::monoToStereo();
    else if (layout == "L-")
    {
        map = ChannelMap::identity (1);
        map.entries.push_back ({ 0, 1, 0.0f });
    }
    else
        return soundscaperMixSpeakers (std::move (node), value, true);
    return std::make_unique<ChannelRemappingNode> (std::move (node), std::move (map));
}

tracktion::graph::GainNode::SoundscaperBlockGain soundscaperBlockGain (std::vector<SoundscaperFaderPoint> points,
    tracktion::graph::PlayHeadState& clock, double sampleRate, double origin, std::shared_ptr<std::atomic<float>> control = {},
    std::optional<SoundscaperChannelMap> channelMap = {})
{
    if (points.empty() && ! channelMap)
        return {};

    const auto previewFrames = static_cast<uint32_t> (sampleRate * 0.015);
    return { [points = std::move (points), control = std::move (control), ramp = SoundscaperFaderPreview {},
            &clock, sampleRate, previewFrames, origin, channelMap]
        (choc::buffer::ChannelArrayView<float> audio, juce::Range<int64_t> frames, float gain, int latencySamples) mutable
    {
        if (gain == 0.0f || (channelMap && channelMap->left == -1 && channelMap->right == -1))
        {
            audio.clear();
            return;
        }

        if (channelMap && audio.getNumChannels() >= 2)
            soundscaper_tracktion_route_channels (audio.getIterator (0).sample, audio.getIterator (1).sample,
                                                 audio.getNumFrames(), channelMap->left, channelMap->right);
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
    }, channelMap ? 2 : 0 };
}

tracktion::graph::GainNode::SoundscaperBlockGain soundscaperRoutingGain (const juce::ValueTree& node,
    Edit& edit, tracktion::graph::PlayHeadState& clock, double sampleRate, bool forRendering)
{
    auto points = readSoundscaperFaderCurve (node.getChildWithName ("SOUNDSCAPERGAIN"), 0.0, 4.0);
    const auto channelMap = forRendering && static_cast<bool> (node.getProperty ("soundscaperFoldOutputForRender", false))
        ? std::optional { SoundscaperChannelMap { -2, -2 } } : readSoundscaperChannelMap (node);
    const auto edgeId = node.getProperty ("soundscaperEdgeId").toString();
    auto control = ! forRendering && edgeId.isNotEmpty() ? edit.soundscaperRoutingPreview (edgeId) : nullptr;
    auto gain = soundscaperBlockGain (std::move (points), clock, sampleRate, 0.0, std::move (control), channelMap);
    if (auto map = readSoundscaperSpeakerMap (node.getProperty ("soundscaperSpeakerMix")))
        gain.remapOutput = [map = std::move (*map)] (std::unique_ptr<graph::Node> input) {
            return std::make_unique<ChannelRemappingNode> (std::move (input), map);
        };
    const auto wide = node.getProperty ("soundscaperDiscreteChannelMap").toString();
    if (wide.isNotEmpty() && wide.length() <= 127)
    {
        auto entries = juce::StringArray::fromTokens (wide, ",", "");
        if (entries.size() <= 32)
        {
            for (const auto& entry : entries)
            {
                const auto sourceChannel = entry.getIntValue();
                if (sourceChannel < -1 || sourceChannel >= 32 || entry != juce::String (sourceChannel))
                {
                    gain.sourceForChannel.clear();
                    break;
                }
                gain.sourceForChannel.push_back (sourceChannel);
            }
        }
    }
    return gain;
}

ChannelMap soundscaperMonitorChannelMap (int programme, int device)
{
    if (device >= programme)
    {
        auto map = ChannelMap::identity (programme);
        map.entries.push_back ({ 0, device - 1, 0.0f });
        return map;
    }
    ChannelMap map;
    const auto add = [&](int source, int ear, float level)
    {
        map.entries.push_back ({ source, device == 1 ? 0 : ear, device == 1 ? level * 0.5f : level });
    };
    const auto front = programme == 6 ? 0.5f : 1.0f;
    add (0, 0, front);
    add (1, 1, front);
    if (programme == 6)
    {
        constexpr auto related = 0.3535533905932738f;
        add (2, 0, related);
        add (2, 1, related);
        add (4, 0, related);
        add (5, 1, related);
    }
    if (device > 2)
        map.entries.push_back ({ 0, device - 1, 0.0f });
    return map;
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
