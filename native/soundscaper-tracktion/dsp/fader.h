// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

struct SoundscaperFaderPoint
{
    double time;
    float value;
    uint32_t linear;
};

struct SoundscaperFaderPreview
{
    float value = 0.0f, target = 0.0f, weight = 0.0f;
    uint32_t framesLeft = 0;
};

struct SoundscaperFaderBlock
{
    double time, samplePeriod;
    float gain, pan, gainPreview, panPreview, polarity;
    uint32_t rampFrames, mono;
};

extern "C" void soundscaper_tracktion_automate_fader (float* left, float* right, size_t frames,
    const SoundscaperFaderPoint* gain, size_t gainCount, const SoundscaperFaderPoint* pan, size_t panCount,
    SoundscaperFaderPreview* gainPreview, SoundscaperFaderPreview* panPreview, const SoundscaperFaderBlock*);
