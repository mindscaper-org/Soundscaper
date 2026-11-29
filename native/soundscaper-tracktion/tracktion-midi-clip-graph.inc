// SPDX-License-Identifier: AGPL-3.0-only

std::unique_ptr<Node> soundscaperMidiSynth (MidiClip& clip, Plugin& synth, const TrackMuteState& trackMuteState,
                                           std::unique_ptr<Node> node, const CreateNodeParams& params)
{
    node = createNodeForPlugin (synth, &trackMuteState, std::move (node), params);
    const auto mix = synth.state.getChildWithName ("SOUNDSCAPERMIDIMIX");
    if (! mix.isValid())
        return node;

    const auto offset = static_cast<double> (mix.getProperty ("sourceOffset", -1.0));
    if (! std::isfinite (offset) || offset < 0.0)
        return node;

    std::array curves { readSoundscaperFaderCurve (mix.getChildWithName ("LEFT"), 0.0, 1.0, std::nullopt),
                        readSoundscaperFaderCurve (mix.getChildWithName ("RIGHT"), 0.0, 1.0, std::nullopt) };
    if (curves[0].empty() || curves[1].empty())
        return node;

    const auto position = clip.getPosition();
    const auto origin = (position.getStart() - position.offset).inSeconds() + offset;
    auto processor = std::make_unique<GainNode> (std::move (node), [] { return 1.0f; });
    processor->setSoundscaperBlockGain ({
        [curves = std::move (curves), &clock = params.processState.playHeadState, rate = params.sampleRate, origin]
        (choc::buffer::ChannelArrayView<float> audio, juce::Range<int64_t> frames, float gain, int latency)
        {
            const auto timelineFrame = clock.playHead.referenceSamplePositionToTimelinePosition (frames.getStart());
            const auto time = double (timelineFrame - latency) / rate - origin;
            for (choc::buffer::ChannelCount channel = 0; channel < audio.getNumChannels() && channel < curves.size(); ++channel)
                soundscaper_tracktion_apply_gain_curve (audio.getIterator (channel).sample, audio.getNumFrames(),
                    curves[channel].data(), curves[channel].size(), time, 1.0 / rate, gain, -1.0f, 0, nullptr);
        }});
    return processor;
}

std::unique_ptr<Node> soundscaperMidiClipFades (MidiClip& clip, std::unique_ptr<Node> node, const CreateNodeParams& params)
{
    const auto state = clip.state.getChildWithName ("SOUNDSCAPERMIDIFADES");
    const auto offset = static_cast<double> (state["sourceOffset"]);
    const auto length = static_cast<double> (state["duration"]);
    const auto inDuration = static_cast<double> (state["inDuration"]);
    const auto outDuration = static_cast<double> (state["outDuration"]);
    if (! std::isfinite (offset) || offset < 0.0 || ! std::isfinite (length) || length <= 0.0
        || ! std::isfinite (inDuration) || inDuration < 0.0 || inDuration > length
        || ! std::isfinite (outDuration) || outDuration < 0.0 || outDuration > length)
        return node;

    const auto position = clip.getPosition();
    const auto start = position.getStart() - position.offset + TimeDuration::fromSeconds (offset);
    const auto end = start + TimeDuration::fromSeconds (length);
    const auto exponent = [&state] (const char* key)
    {
        const auto value = static_cast<double> (state.getProperty (key, 1.0));
        return value >= 0.15 && value <= 6.0 ? value : 1.0;
    };
    const auto curve = [&state] (const char* key)
    {
        return static_cast<bool> (state.getProperty (key, false)) ? AudioFadeCurve::linear : AudioFadeCurve::convex;
    };
    node = makeNode<FadeInOutNode> (std::move (node), params.processState,
                                    TimeRange (start, TimeDuration::fromSeconds (inDuration)),
                                    TimeRange (end - TimeDuration::fromSeconds (outDuration), end),
                                    curve ("inLinear"), curve ("outLinear"), true,
                                    exponent ("inExponent"), exponent ("outExponent"));
    // A temporary render can crop the input without moving the authored fades.
    if (position.getStart() > start || position.getEnd() < end)
        node = makeNode<FadeInOutNode> (std::move (node), params.processState,
                                        TimeRange (position.getStart(), TimeDuration()),
                                        TimeRange (position.getEnd(), TimeDuration()),
                                        AudioFadeCurve::linear, AudioFadeCurve::linear, true);
    return node;
}

std::unique_ptr<Node> createNodeForSoundscaperMidiClip (MidiClip& clip, const TrackMuteState& trackMuteState,
                                                        const CreateNodeParams& params, ClipRole role)
{
    auto node = createNodeForMidiClip (clip, trackMuteState, params, role);
    auto* plugins = clip.getPluginList();
    const auto& channels = clip.getSoundscaperMidiChannels();
    if (plugins == nullptr || plugins->size() <= channels.size())
        return node;

    if (params.includePlugins)
    {
        for (auto plugin : *plugins)
            plugin->initialiseFully();
        node = soundscaperMidiSynth (clip, *(*plugins)[0], trackMuteState, std::move (node), params);
    }

    if (! channels.isEmpty())
    {
        // The track Combiner follows a single chain into each clip. Use a
        // nested Combiner to schedule the parallel oscillator chains together.
        auto mix = std::make_unique<CombiningNode> (clip.itemID, params.processState);
        const auto range = clip.getEditTimeRange();
        mix->addInput (std::move (node), range, false);
        for (int index = 0; index < channels.size(); ++index)
        {
            auto* synth = (*plugins)[index + 1];
            auto channel = createNodeForMidiClip (clip, trackMuteState, params, role, channels[index], synth->itemID);
            if (params.includePlugins)
                channel = soundscaperMidiSynth (clip, *synth, trackMuteState, std::move (channel), params);
            mix->addInput (std::move (channel), range, false);
        }
        node = std::move (mix);
    }

    if (! params.includePlugins)
        return node;

    // A clip insert sees the combined output of all its MIDI channels.
    node = soundscaperApplyClipGain (clip, clip.getEditTimeRange(), std::move (node), params);
    node = soundscaperMidiClipFades (clip, std::move (node), params);
    return createPluginNodeForList (*plugins, &trackMuteState, std::move (node), params.processState.playHeadState,
                                    params, channels.size() + 1);
}
