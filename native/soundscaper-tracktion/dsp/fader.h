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
    float gain, pan, gainPreview, panPreview, postGain;
    uint32_t rampFrames, mono;
};

extern "C" void soundscaper_tracktion_automate_fader (float* left, float* right, size_t frames,
    const SoundscaperFaderPoint* gain, size_t gainCount, const SoundscaperFaderPoint* pan, size_t panCount,
    const SoundscaperFaderPoint* mute, size_t muteCount,
    SoundscaperFaderPreview* gainPreview, SoundscaperFaderPreview* panPreview, const SoundscaperFaderBlock*);

extern "C" void soundscaper_tracktion_route_channels (float* left, float* right, size_t frames, int32_t leftSource, int32_t rightSource);

extern "C" void soundscaper_tracktion_automate_discrete_fader (
    float* const* channels, size_t channelCount, size_t start, size_t frames,
    const SoundscaperFaderPoint* gain, size_t gainCount, const SoundscaperFaderPoint* mute, size_t muteCount,
    SoundscaperFaderPreview* gainPreview, const SoundscaperFaderBlock*);

extern "C" void soundscaper_tracktion_apply_gain_curve (float* samples, size_t frames,
    const SoundscaperFaderPoint* points, size_t count, double time, double samplePeriod, float multiplier,
    float preview, uint32_t previewFrames, SoundscaperFaderPreview*);

extern "C" size_t soundscaper_tracktion_pitch_span (const SoundscaperFaderPoint* points, size_t count,
    double time, double samplePeriod, size_t maximumFrames, float* semitones);
