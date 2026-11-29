// SPDX-License-Identifier: AGPL-3.0-only

#include "../internal/soundscaper_curve.inc"

bool LowPassPlugin::prepareSoundscaperFilter (double rate)
{
    const SoundscaperFilterSettings settings {
        rate,
        static_cast<double> (state.getProperty ("soundscaperFrequency", 0.0)),
        static_cast<double> (state.getProperty ("soundscaperQuality", 0.0)),
        static_cast<double> (state.getProperty ("soundscaperFilterGain", 0.0)),
        static_cast<uint32_t> (static_cast<int> (state.getProperty ("soundscaperFilterShape", 0))),
        static_cast<uint32_t> (static_cast<int> (state.getProperty ("soundscaperFilterOrder", 2))),
    };
    if (settings.shape < 1 || settings.shape > 5 || ! (settings.frequency >= 0.1 && settings.frequency <= 192000.0)
        || ! (settings.quality >= 0.0 && settings.quality <= 1000.0) || (settings.shape == 3 && settings.quality < 0.1)
        || ! (settings.gainDb >= -72.0 && settings.gainDb <= 72.0)
        || (settings.order != 1 && settings.order != 2 && settings.order != 4 && settings.order != 6 && settings.order != 8))
        return false;

    soundscaper_tracktion_prepare_filter (&soundscaperFilter, &settings);
    soundscaperFrequency = readSoundscaperFaderCurve (state.getChildWithName ("SOUNDSCAPERFREQUENCY"), 10.0, 24000.0);
    soundscaperQuality = readSoundscaperFaderCurve (state.getChildWithName ("SOUNDSCAPERQUALITY"), 0.1, 30.0);
    return true;
}

void LowPassPlugin::applySoundscaperFilter (const PluginRenderContext& fc)
{
    auto& buffer = *fc.destBuffer;
    if (buffer.getNumChannels() == 0 || fc.bufferNumSamples <= 0)
        return;

    const auto start = fc.bufferStartSample;
    auto* right = buffer.getNumChannels() > 1 ? buffer.getWritePointer (1, start) : nullptr;
    soundscaper_tracktion_filter (&soundscaperFilter, buffer.getWritePointer (0, start), right,
        static_cast<size_t> (fc.bufferNumSamples), fc.editTime.getStart().inSeconds(),
        soundscaperFrequency.data(), soundscaperFrequency.size(), soundscaperQuality.data(), soundscaperQuality.size());
}
