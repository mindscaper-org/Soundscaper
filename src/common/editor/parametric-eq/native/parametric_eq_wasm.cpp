// SPDX-License-Identifier: AGPL-3.0-only

#include "parametric_eq_processor.h"

#include <algorithm>

namespace {
using namespace soundscaper::peq;
alignas(16) float input[kMaximumChannels][kMaximumBlockSize] {};
alignas(16) float output[kMaximumChannels][kMaximumBlockSize] {};
Processor processor;

void clearOutput(int frames)
{
    const auto bounded = frames > 0 && frames <= kMaximumBlockSize ? frames : kMaximumBlockSize;
    for (auto& channel : output) std::fill_n(channel, bounded, 0.0f);
}
}

extern "C" {
int peq_abi_version() { return kAbiVersion; }
int peq_maximum_block_size() { return kMaximumBlockSize; }
int peq_maximum_channels() { return kMaximumChannels; }
int peq_maximum_bands() { return kMaximumBands; }
int peq_maximum_sections() { return kMaximumSections; }
int peq_linear_memory_bytes() { return kLinearMemoryBytes; }

int peq_initialize(int sampleRate, int channels)
{
    const auto status = processor.initialize(sampleRate, channels);
    if (status == PEQ_OK) clearOutput(kMaximumBlockSize);
    return status;
}

int peq_channel_count() { return processor.channelCount(); }
int peq_sample_rate() { return processor.sampleRate(); }
float* peq_input_pointer(int channel)
{
    return channel >= 0 && channel < kMaximumChannels ? input[channel] : nullptr;
}

float* peq_output_pointer(int channel)
{
    return channel >= 0 && channel < kMaximumChannels ? output[channel] : nullptr;
}

int peq_begin_configuration(int bands, int sections, double outputGainDb)
{
    return processor.beginConfiguration(bands, sections, outputGainDb);
}

int peq_set_band(int index, int firstSection, int sections, double wet)
{
    return processor.setBand(index, firstSection, sections, wet);
}

int peq_set_section(int index, double g, double k, double m0, double m1, double m2)
{
    return processor.setSection(index, g, k, m0, m1, m2);
}

int peq_begin_semantic_configuration(int bands, double outputGainDb)
{
    return processor.beginSemanticConfiguration(bands, outputGainDb);
}

int peq_set_semantic_band(int index, int type, int slopeDbPerOctave,
    double frequencyHz, double gainDb, double q, double wet)
{
    return processor.setSemanticBand(index, type, slopeDbPerOctave, frequencyHz, gainDb, q, wet);
}

int peq_commit_configuration(int mode, int transitionFrames)
{
    return processor.commitConfiguration(mode, transitionFrames);
}

int peq_is_transitioning() { return processor.isTransitioning() ? 1 : 0; }

int peq_process(int frames)
{
    const float* sources[kMaximumChannels];
    float* destinations[kMaximumChannels];
    for (int channel = 0; channel < processor.channelCount(); ++channel) {
        sources[channel] = input[channel];
        destinations[channel] = output[channel];
    }
    const auto status = processor.process(sources, destinations, 0, frames, processor.channelCount());
    if (status < 0) clearOutput(frames);
    return status;
}

int peq_reset() { return processor.reset(); }
double peq_response_db(int configuration, double frequencyHz)
{
    return processor.responseDb(configuration, frequencyHz);
}
}
