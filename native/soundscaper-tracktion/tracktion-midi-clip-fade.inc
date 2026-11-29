// SPDX-License-Identifier: AGPL-3.0-only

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
