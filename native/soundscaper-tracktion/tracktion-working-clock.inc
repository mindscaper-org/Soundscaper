// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include <array>

extern "C" void soundscaper_tracktion_make_upsample_kernel (float* table);
extern "C" void soundscaper_tracktion_upsample (float* destination, const float* source, size_t sourceLength,
                                               size_t frames, double phase, double step, const float* table);

namespace tracktion::inline engine::soundscaper_working_clock
{
inline double requestedRate (const AudioClipBase& clip)
{
    const auto rate = static_cast<double> (clip.state.getProperty ("soundscaperStretchSampleRate", 0.0));
    return rate >= 8000.0 && rate <= 192000.0 && std::floor (rate) == rate && clip.getPitchChange() > 0.0f
        && (soundscaper_split_stretch::supportsWindow (clip) || soundscaper_split_stretch::loopPeriod (clip)) ? rate : 0.0;
}

// Match the radius and phase count of the Rust kernel.
constexpr auto radius = 24;
constexpr auto phaseCount = 1024;

inline const float* kernel()
{
    static const auto table = []
    {
        std::array<float, (phaseCount + 1) * 2 * radius> weights {};
        soundscaper_tracktion_make_upsample_kernel (weights.data());
        return weights;
    }();
    return table.data();
}

class Input
{
public:
    Input (SampleRange sourceRange, double sourceRate, double outputRate)
        : range (sourceRange), step (sourceRate / outputRate), length (std::llround (double (range.getLength()) / step)) {}

    void setLeadingSilence (int frames) { position = -frames; }

    bool read (AudioFileCache::Reader& reader, juce::AudioBuffer<float>& destination, int offset, int frames)
    {
        const auto silence = (int) juce::jlimit (SampleCount (0), SampleCount (frames), -position);
        const auto first = position + silence;
        const auto available = (int) juce::jlimit (SampleCount (0), SampleCount (frames - silence), length - first);
        const auto channels = ChannelConfiguration::canonical (destination.getNumChannels());
        // Even with sinc overlap, each source read stays below Tracktion's 48k cache window.
        constexpr int maxBlock = 16384;
        for (int done = 0; done < available;)
        {
            const auto count = std::min (maxBlock, available - done);
            const auto phase = double (first + done) * step;
            const auto begin = std::max (SampleCount (0), SampleCount (phase) - radius + 1);
            const auto end = std::min (range.getLength(), SampleCount (double (first + done + count - 1) * step) + radius + 1);
            const auto inputFrames = int (end - begin);
            input.setSize (destination.getNumChannels(), inputFrames, false, false, true);
            reader.setReadPosition (range.getStart() + begin);
            if (! reader.readSamples (inputFrames, input, channels, 0, channels, 5000))
                return false;
            for (int channel = 0; channel < destination.getNumChannels(); ++channel)
                soundscaper_tracktion_upsample (destination.getWritePointer (channel, offset + silence + done),
                    input.getReadPointer (channel), (size_t) inputFrames, (size_t) count, phase - double (begin), step, kernel());
            done += count;
        }
        position += frames;
        return true;
    }

private:
    const SampleRange range;
    const double step;
    const SampleCount length;
    SampleCount position = 0;
    juce::AudioBuffer<float> input;
};
}
