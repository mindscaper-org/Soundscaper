// SPDX-License-Identifier: AGPL-3.0-only

extern "C" void soundscaper_tracktion_apply_shaped_fade (float* const* channels, size_t channelCount,
                                                         size_t start, size_t length, double firstAlpha,
                                                         double lastAlpha, double exponent);

inline void applyFade (juce::AudioBuffer<float>& buffer, int start, int length,
                       AudioFadeCurve::Type type, double exponent, float firstAlpha, float lastAlpha)
{
    if (exponent == 1.0)
        AudioFadeCurve::applyCrossfadeSection (buffer, start, length, type, firstAlpha, lastAlpha);
    else if (! buffer.hasBeenCleared())
        soundscaper_tracktion_apply_shaped_fade (buffer.getArrayOfWritePointers(), size_t (buffer.getNumChannels()),
                                                size_t (start), size_t (length), firstAlpha, lastAlpha, exponent);
}
