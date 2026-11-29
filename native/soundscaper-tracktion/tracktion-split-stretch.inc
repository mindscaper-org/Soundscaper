// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

namespace tracktion::inline engine::soundscaper_split_stretch
{
inline const juce::Identifier spanType ("SOUNDSCAPERSTRETCHSPAN");

inline bool supportsWindow (const AudioClipBase& clip)
{
    return clip.usesTimeStretchedProxy() && ! clip.getAutoTempo() && ! clip.getAutoPitch()
        && ! clip.isUsingARA() && ! clip.isLooping();
}

inline std::optional<ClipPosition> read (const AudioClipBase& clip)
{
    const auto stored = clip.state.getChildWithName (spanType);
    // A later speed change gives the clip a different source-time mapping.
    if (! stored.isValid() || ! supportsWindow (clip)
        || static_cast<double> (stored["speed"]) != clip.getSpeedRatio())
        return std::nullopt;

    const auto start = static_cast<double> (stored["start"]);
    const auto end = static_cast<double> (stored["end"]);
    const auto offset = static_cast<double> (stored["offset"]);
    const auto maximum = Edit::getMaximumEditEnd().inSeconds();
    if (! (start >= 0.0 && start < end && end <= maximum && offset >= 0.0 && offset <= maximum))
        return std::nullopt;

    const auto current = clip.getPosition();
    const auto first = current.offset.inSeconds() - offset;
    const auto length = end - start;
    const auto last = first + current.getLength().inSeconds();
    const auto tolerance = std::numeric_limits<double>::epsilon() * std::max ({ 1.0, end, offset, current.getEnd().inSeconds() });
    if (first < -tolerance || last > length + tolerance)
        return std::nullopt;

    return ClipPosition { { TimePosition::fromSeconds (start), TimePosition::fromSeconds (end) },
                          TimeDuration::fromSeconds (offset) };
}

inline double loopPlaybackRate (const AudioClipBase& clip)
{
    return static_cast<double> (clip.state.getProperty ("soundscaperLoopProxyRate", 0.0));
}

inline std::optional<ClipPosition> loopPeriod (const AudioClipBase& clip)
{
    const auto rate = loopPlaybackRate (clip);
    if (! (std::isfinite (rate) && rate > 0.0) || ! clip.usesTimeStretchedProxy()
        || ! clip.isLooping() || clip.getAutoTempo() || clip.getAutoPitch() || clip.isUsingARA())
        return std::nullopt;

    const auto period = clip.getLoopLength() * rate;
    const auto origin = toDuration (clip.getLoopStart()) * rate;
    if (! (period > 0_td && origin >= 0_td && origin + period <= toDuration (Edit::getMaximumEditEnd())))
        return std::nullopt;

    // The same source period serves all clip lengths, placements and phases.
    return ClipPosition { { {}, period }, origin };
}

inline double playbackRate (const AudioClipBase& clip)
{
    const auto rate = static_cast<double> (clip.state.getProperty ("soundscaperStretchPlaybackRate", 1.0));
    if (rate == 1.0 || ! (rate >= 0.01 && rate <= 3.0) || ! supportsWindow (clip))
        return 1.0;
    const auto position = clip.getPosition();
    const auto length = position.getLength().inSeconds() * rate;
    const auto offset = position.getOffset().inSeconds() * rate;
    const auto maximum = Edit::getMaximumEditEnd().inSeconds();
    if (! (length > 0.0 && length <= maximum && offset >= 0.0 && offset <= maximum))
        return 1.0;
    return rate;
}

inline std::optional<ClipPosition> proxyWindow (const AudioClipBase& clip)
{
    if (const auto period = loopPeriod (clip))
        return period;
    if (const auto rate = playbackRate (clip); rate != 1.0)
    {
        const auto position = clip.getPosition();
        return ClipPosition { { {}, position.getLength() * rate }, position.getOffset() * rate };
    }
    return read (clip);
}

inline std::optional<ClipPosition> capture (const Clip& clip)
{
    if (auto* wave = dynamic_cast<const WaveAudioClip*> (&clip); wave != nullptr && supportsWindow (*wave))
        return read (*wave).value_or (wave->getPosition());
    return std::nullopt;
}

inline juce::String preciseSeconds (double seconds)
{
    return juce::String (seconds, std::numeric_limits<double>::max_digits10, true);
}

inline void store (Clip& clip, const std::optional<ClipPosition>& position)
{
    if (! position)
        return;

    juce::ValueTree span (spanType);
    span.setProperty ("start", preciseSeconds (position->getStart().inSeconds()), nullptr);
    span.setProperty ("end", preciseSeconds (position->getEnd().inSeconds()), nullptr);
    span.setProperty ("offset", preciseSeconds (position->offset.inSeconds()), nullptr);
    span.setProperty ("speed", preciseSeconds (clip.getSpeedRatio()), nullptr);

    auto old = clip.state.getChildWithName (spanType);
    auto* undo = &clip.edit.getUndoManager();
    if (old.isValid())
    {
        if (span.isEquivalentTo (old))
            return;
        clip.state.removeChild (old, undo);
    }
    clip.state.addChild (span, -1, undo);
}

inline HashCode cacheKey (HashCode hash, const ClipPosition& original)
{
    return (juce::String (hash) + ';' + preciseSeconds (original.getLength().inSeconds())
            + ';' + preciseSeconds (original.offset.inSeconds())).hashCode64();
}

inline TimeDuration offsetInProxy (const AudioClipBase& clip)
{
    if (const auto source = read (clip))
        return juce::jmax (0_td, clip.getPosition().offset - source->offset);
    return {};
}
}
