// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "../internal/soundscaper_fader.h"

struct SoundscaperFilterSettings
{
    double sampleRate, frequency, quality, gainDb;
    uint32_t shape, order;
};

struct SoundscaperFilterState
{
    struct Coefficient { double b0, b1, b2, a1, a2; };
    struct Delay { double first, second; };
    SoundscaperFilterSettings settings;
    Coefficient coefficients[4];
    Delay left[4], right[4];
    double frequency, quality;
    uint32_t sections;
    SoundscaperFaderPreview frequencyRamp, qualityRamp;
};

struct SoundscaperFilterBlock
{
    double time;
    float frequencyPreview, qualityPreview;
    uint32_t previewFrames;
};

extern "C" void soundscaper_tracktion_prepare_filter (SoundscaperFilterState*, const SoundscaperFilterSettings*);
extern "C" void soundscaper_tracktion_filter (SoundscaperFilterState*, float* left, float* right, size_t frames,
    const SoundscaperFilterBlock*, const SoundscaperFaderPoint* frequency, size_t frequencyCount,
    const SoundscaperFaderPoint* quality, size_t qualityCount);
