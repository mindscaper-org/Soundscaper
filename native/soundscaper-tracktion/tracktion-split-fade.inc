// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

namespace tracktion::inline engine::soundscaper_split_fade
{
struct Windows
{
    std::optional<TimeRange> fadeIn, fadeOut;
    double inExponent = 1.0, outExponent = 1.0;
};

inline const juce::Identifier windowsType ("SOUNDSCAPERFADEWINDOWS");

inline std::optional<TimeRange> readWindow (const juce::ValueTree& windows, const char* firstKey, const char* lastKey)
{
    if (! windows.hasProperty (firstKey) || ! windows.hasProperty (lastKey))
        return std::nullopt;
    const auto first = static_cast<double> (windows[firstKey]);
    const auto last = static_cast<double> (windows[lastKey]);
    if (! std::isfinite (first) || ! std::isfinite (last) || first >= last)
        return std::nullopt;
    return TimeRange (TimePosition::fromSeconds (first), TimePosition::fromSeconds (last));
}

inline Windows read (const AudioClipBase& clip)
{
    const auto windows = clip.state.getChildWithName (windowsType);
    if (! windows.isValid() || clip.getAutoCrossfade())
        return {};
    const auto exponent = [&windows] (const char* key)
    {
        const auto value = static_cast<double> (windows.getProperty (key, 1.0));
        return value >= 0.15 && value <= 6.0 ? value : 1.0;
    };
    return { readWindow (windows, "inFrom", "inTo"), readWindow (windows, "outFrom", "outTo"),
             exponent ("inExponent"), exponent ("outExponent") };
}

inline Windows capture (Clip& clip, std::optional<TimePosition> split = std::nullopt)
{
    auto audio = dynamic_cast<WaveAudioClip*> (&clip);
    if (audio == nullptr || audio->getAutoCrossfade())
        return {};

    const auto position = audio->getPosition();
    const auto mediaOrigin = toDuration (position.getStart() - position.offset);
    const auto stored = read (*audio);
    const auto captureFade = [split, mediaOrigin] (std::optional<TimeRange> original, TimeRange fade)
    {
        if (original)
            return std::optional<TimeRange> (*original + mediaOrigin);
        if (! fade.isEmpty() && (! split || (fade.getStart() < *split && *split < fade.getEnd())))
            return std::optional<TimeRange> (fade);
        return std::optional<TimeRange> {};
    };
    const auto fadeIn = audio->getFadeInBehaviour() == AudioClipBase::gainFade ? audio->getFadeIn() : TimeDuration {};
    const auto fadeOut = audio->getFadeOutBehaviour() == AudioClipBase::gainFade ? audio->getFadeOut() : TimeDuration {};
    return { captureFade (stored.fadeIn, { position.getStart(), fadeIn }),
             captureFade (stored.fadeOut, { position.getEnd() - fadeOut, position.getEnd() }),
             stored.inExponent, stored.outExponent };
}

inline void store (Clip& clip, const Windows& audible, std::optional<TimePosition> originalMediaOrigin = std::nullopt)
{
    if (! audible.fadeIn && ! audible.fadeOut)
        return;

    const auto position = clip.getPosition();
    const auto mediaOrigin = originalMediaOrigin.value_or (position.getStart() - position.offset);
    juce::ValueTree windows (windowsType);
    const auto writeWindow = [&windows, mediaOrigin] (const TimeRange& range, const char* firstKey, const char* lastKey)
    {
        const auto seconds = [] (TimeDuration time)
        {
            return juce::String (time.inSeconds(), std::numeric_limits<double>::max_digits10, true);
        };
        windows.setProperty (firstKey, seconds (range.getStart() - mediaOrigin), nullptr);
        windows.setProperty (lastKey, seconds (range.getEnd() - mediaOrigin), nullptr);
    };
    if (audible.fadeIn)
        writeWindow (*audible.fadeIn, "inFrom", "inTo");
    if (audible.fadeOut)
        writeWindow (*audible.fadeOut, "outFrom", "outTo");
    if (audible.inExponent != 1.0)
        windows.setProperty ("inExponent", audible.inExponent, nullptr);
    if (audible.outExponent != 1.0)
        windows.setProperty ("outExponent", audible.outExponent, nullptr);

    auto& undo = clip.edit.getUndoManager();
    const auto previous = clip.state.getChildWithName (windowsType);
    if (previous.isValid())
    {
        if (windows.isEquivalentTo (previous))
            return;
        clip.state.removeChild (previous, &undo);
    }
    clip.state.addChild (windows, -1, &undo);
}
}
