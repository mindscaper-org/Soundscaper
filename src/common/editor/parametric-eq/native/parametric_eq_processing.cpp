// SPDX-License-Identifier: AGPL-3.0-only

#include "parametric_eq_processor.h"

#include <cmath>

namespace soundscaper::peq {
TptValues DifferencePerFrame(
    const TptValues& target,
    const TptValues& current,
    int frames)
{
    const double inverseFrames = 1.0 / static_cast<double>(frames);
    return {
        (target.g - current.g) * inverseFrames,
        (target.k - current.k) * inverseFrames,
        (target.m0 - current.m0) * inverseFrames,
        (target.m1 - current.m1) * inverseFrames,
        (target.m2 - current.m2) * inverseFrames
    };
}

bool IsValidTpt(const TptValues& values)
{
    if (!(values.g > 0.0) || !(values.k > 0.0)
        || !IsBoundedCoefficient(values.g)
        || !IsBoundedCoefficient(values.k)
        || !IsBoundedCoefficient(values.m0)
        || !IsBoundedCoefficient(values.m1)
        || !IsBoundedCoefficient(values.m2)) {
        return false;
    }
    const double denominator = 1.0 + values.g * (values.g + values.k);
    return IsFinite(denominator) && denominator > 0.0;
}

void UpdateSectionCache(TptSection& section)
{
    const TptValues& values = section.current;
    section.inverseDenominator = 1.0
        / (1.0 + values.g * (values.g + values.k));
}

void UpdateOutputGainCache(Bank& bank)
{
    bank.outputGain = std::exp(kDecibelsToNaturalLog * bank.outputGainDb);
}

void ClearSectionState(TptSection& section)
{
    for (int channel = 0; channel < kMaximumChannels; ++channel) {
        section.state[channel][0] = 0.0;
        section.state[channel][1] = 0.0;
    }
}

void ResetBankState(Bank& bank)
{
    for (int section = 0; section < bank.sectionCount; ++section) {
        ClearSectionState(bank.sections[section]);
    }
}

namespace {
TptValues Add(const TptValues& value, const TptValues& increment)
{
    return {
        value.g + increment.g,
        value.k + increment.k,
        value.m0 + increment.m0,
        value.m1 + increment.m1,
        value.m2 + increment.m2
    };
}

void FinishCoefficientSmoothing(Bank& bank)
{
    bank.smoothTotalFrames = 0;
    bank.smoothRemainingFrames = 0;
    bank.outputGainDb = bank.outputGainTargetDb;
    bank.outputGainStepDb = 0.0;
    UpdateOutputGainCache(bank);
    for (int section = 0; section < bank.sectionCount; ++section) {
        bank.sections[section].current = bank.sections[section].finalTarget;
        bank.sections[section].target = bank.sections[section].finalTarget;
        bank.sections[section].step = {};
        UpdateSectionCache(bank.sections[section]);
    }
}

double RaisedCosine(double progress)
{
    if (progress <= 0.0) {
        return 0.0;
    }
    if (progress >= 1.0) {
        return 1.0;
    }
    return 0.5 - 0.5 * std::cos(kPi * progress);
}

bool SemanticValueAtTarget(double current, double target)
{
    return current == target
        || std::fabs(current - target) <= kSemanticSnapThreshold;
}

void FinishSemanticSlice(Bank& bank)
{
    bool anyActive = false;
    for (int bandIndex = 0; bandIndex < bank.bandCount; ++bandIndex) {
        Band& band = bank.bands[bandIndex];
        if (!band.semanticActive) {
            continue;
        }
        for (int offset = 0; offset < band.sectionCount; ++offset) {
            TptSection& section = bank.sections[band.firstSection + offset];
            section.current = section.target;
            section.step = {};
            UpdateSectionCache(section);
        }
        if (band.finishAfterSlice) {
            band.log2Frequency = band.targetLog2Frequency;
            band.logQ = band.targetLogQ;
            band.gainDb = band.targetGainDb;
            band.semanticActive = false;
            band.finishAfterSlice = false;
            band.exactIdentity = IsGainBandType(band.type)
                && band.gainDb == 0.0;
        }
        anyActive = anyActive || band.semanticActive;
    }
    bank.semanticBandsActive = anyActive;
}

double ProcessSection(TptSection& section, double input, int channel)
{
    const TptValues& values = section.current;
    double& state1 = section.state[channel][0];
    double& state2 = section.state[channel][1];
    const double high = (input - (values.g + values.k) * state1 - state2)
        * section.inverseDenominator;
    const double band = state1 + values.g * high;
    const double low = state2 + values.g * band;
    state1 = 2.0 * band - state1;
    state2 = 2.0 * low - state2;
    return values.m0 * high + values.m1 * band + values.m2 * low;
}

double ProcessBank(Bank& bank, double input, int channel)
{
    double output = input;
    for (int bandIndex = 0; bandIndex < bank.bandCount; ++bandIndex) {
        const Band& band = bank.bands[bandIndex];
        const double dry = output;
        for (int offset = 0; offset < band.sectionCount; ++offset) {
            output = ProcessSection(
                bank.sections[band.firstSection + offset], output, channel);
        }
        output = band.exactIdentity
            ? dry
            : dry + (output - dry) * band.wet;
    }
    return output * bank.outputGain;
}

void FlushBankStates(Bank& bank, int channels)
{
    for (int section = 0; section < bank.sectionCount; ++section) {
        for (int channel = 0; channel < channels; ++channel) {
            for (int state = 0; state < 2; ++state) {
                double& value = bank.sections[section].state[channel][state];
                if (std::fabs(value) < kStateFlushThreshold) {
                    value = 0.0;
                }
            }
        }
    }
}
}

bool Processor::prepareSemanticSlice(Bank& bank) const
{
    const double retention = designIntervalRetention;
    bool anyActive = false;
    for (int bandIndex = 0; bandIndex < bank.bandCount; ++bandIndex) {
        Band& band = bank.bands[bandIndex];
        if (!band.semanticActive) {
            continue;
        }
        anyActive = true;
        const bool finishing = SemanticValueAtTarget(
                band.log2Frequency, band.targetLog2Frequency)
            && SemanticValueAtTarget(band.logQ, band.targetLogQ)
            && SemanticValueAtTarget(band.gainDb, band.targetGainDb);
        band.finishAfterSlice = finishing;
        const double nextFrequency = finishing
            ? band.targetLog2Frequency
            : band.targetLog2Frequency
                + (band.log2Frequency - band.targetLog2Frequency) * retention;
        const double nextQ = finishing
            ? band.targetLogQ
            : band.targetLogQ + (band.logQ - band.targetLogQ) * retention;
        const double nextGain = finishing
            ? band.targetGainDb
            : band.targetGainDb + (band.gainDb - band.targetGainDb) * retention;
        TptValues designed[kMaximumSectionsPerBand] {};
        if (!DesignBandAt(sampleRateHz, band, nextFrequency, nextGain, nextQ, designed)) {
            return false;
        }
        for (int offset = 0; offset < band.sectionCount; ++offset) {
            TptSection& section = bank.sections[band.firstSection + offset];
            section.target = finishing ? section.finalTarget : designed[offset];
            section.step = DifferencePerFrame(
                section.target, section.current, kDesignIntervalFrames);
        }
    }
    bank.semanticSliceRemainingFrames = anyActive
        ? kDesignIntervalFrames
        : 0;
    return true;
}

bool Processor::advanceBank(Bank& bank) const
{
    if (bank.semanticConfiguration) {
        if (bank.semanticBandsActive
            && bank.semanticSliceRemainingFrames == 0
            && !prepareSemanticSlice(bank)) {
            return false;
        }
        if (bank.semanticSliceRemainingFrames > 0) {
            for (int bandIndex = 0; bandIndex < bank.bandCount; ++bandIndex) {
                Band& band = bank.bands[bandIndex];
                if (!band.semanticActive) {
                    continue;
                }
                band.log2Frequency = band.targetLog2Frequency
                    + (band.log2Frequency - band.targetLog2Frequency)
                        * smoothingRetention;
                band.logQ = band.targetLogQ
                    + (band.logQ - band.targetLogQ) * smoothingRetention;
                band.gainDb = band.targetGainDb
                    + (band.gainDb - band.targetGainDb) * smoothingRetention;
                for (int offset = 0; offset < band.sectionCount; ++offset) {
                    TptSection& section = bank.sections[band.firstSection + offset];
                    section.current = Add(section.current, section.step);
                    UpdateSectionCache(section);
                }
            }
            --bank.semanticSliceRemainingFrames;
            if (bank.semanticSliceRemainingFrames == 0) {
                FinishSemanticSlice(bank);
            }
        }
        if (bank.outputSemanticActive) {
            bank.outputGainDb = bank.outputGainTargetDb
                + (bank.outputGainDb - bank.outputGainTargetDb)
                    * smoothingRetention;
            if (SemanticValueAtTarget(
                    bank.outputGainDb, bank.outputGainTargetDb)) {
                bank.outputGainDb = bank.outputGainTargetDb;
                bank.outputSemanticActive = false;
            }
            UpdateOutputGainCache(bank);
        }
    } else if (bank.smoothRemainingFrames > 0) {
        for (int section = 0; section < bank.sectionCount; ++section) {
            bank.sections[section].current = Add(
                bank.sections[section].current,
                bank.sections[section].step);
            UpdateSectionCache(bank.sections[section]);
        }
        bank.outputGainDb += bank.outputGainStepDb;
        UpdateOutputGainCache(bank);
        --bank.smoothRemainingFrames;
        if (bank.smoothRemainingFrames == 0) {
            FinishCoefficientSmoothing(bank);
        }
    }
    for (int band = 0; band < bank.bandCount; ++band) {
        Band& value = bank.bands[band];
        if (value.wetRemainingFrames <= 0) {
            continue;
        }
        const int completed = value.wetTotalFrames
            - value.wetRemainingFrames + 1;
        const double mix = RaisedCosine(
            static_cast<double>(completed)
            / static_cast<double>(value.wetTotalFrames));
        value.wet = value.wetStart
            + (value.wetTarget - value.wetStart) * mix;
        --value.wetRemainingFrames;
        if (value.wetRemainingFrames == 0) {
            value.wet = value.wetTarget;
            value.wetStart = value.wetTarget;
            value.wetTotalFrames = 0;
        }
    }
    return true;
}

int Processor::process(const float* const* input, float* const* output,
    int firstFrame, int frames, int channelCount)
{
    if (channels == 0) {
        return PEQ_ERROR_NOT_INITIALIZED;
    }
    if (!banks[activeBank].valid) {
        return PEQ_ERROR_NO_ACTIVE_CONFIGURATION;
    }
    if (firstFrame < 0 || frames <= 0 || frames > kMaximumBlockSize
        || channelCount < 1 || channelCount > channels) {
        return PEQ_ERROR_INVALID_ARGUMENT;
    }
    for (int channel = 0; channel < channelCount; ++channel) {
        for (int frame = 0; frame < frames; ++frame) {
            if (!std::isfinite(input[channel][firstFrame + frame])) {
                ResetBankState(banks[activeBank]);
                if (transitionTargetBank >= 0) {
                    ResetBankState(banks[transitionTargetBank]);
                }
                return PEQ_ERROR_NONFINITE_AUDIO;
            }
        }
    }
    for (int frame = 0; frame < frames; ++frame) {
        Bank& active = banks[activeBank];
        if (!advanceBank(active)) {
            ResetBankState(active);
            if (transitionTargetBank >= 0) {
                ResetBankState(banks[transitionTargetBank]);
            }
            return PEQ_ERROR_INVALID_CONFIGURATION;
        }
        const bool transitioning = transitionTargetBank >= 0;
        Bank* target = transitioning ? &banks[transitionTargetBank] : nullptr;
        const double crossfade = transitioning
            ? RaisedCosine(static_cast<double>(
                transitionTotalFrames - transitionRemainingFrames + 1)
                / static_cast<double>(transitionTotalFrames))
            : 0.0;
        for (int channel = 0; channel < channelCount; ++channel) {
            const double sample = static_cast<double>(input[channel][firstFrame + frame]);
            const double activeOutput = ProcessBank(active, sample, channel);
            const double filtered = target
                ? activeOutput
                    + (ProcessBank(*target, sample, channel) - activeOutput)
                        * crossfade
                : activeOutput;
            if (!IsFinite(filtered)) {
                ResetBankState(active);
                if (target) {
                    ResetBankState(*target);
                }
                return PEQ_ERROR_NONFINITE_AUDIO;
            }
            output[channel][firstFrame + frame] = static_cast<float>(filtered);
        }
        if (transitioning) {
            --transitionRemainingFrames;
            if (transitionRemainingFrames == 0) {
                activeBank = transitionTargetBank;
                transitionTargetBank = -1;
                transitionTotalFrames = 0;
            }
        }
        --framesUntilStateFlush;
        if (framesUntilStateFlush == 0) {
            FlushBankStates(banks[activeBank], channels);
            if (transitionTargetBank >= 0) {
                FlushBankStates(banks[transitionTargetBank], channels);
            }
            framesUntilStateFlush = 128;
        }
    }
    return frames;
}

int Processor::reset()
{
    if (channels == 0) {
        return PEQ_ERROR_NOT_INITIALIZED;
    }
    ResetBankState(banks[activeBank]);
    if (transitionTargetBank >= 0) {
        ResetBankState(banks[transitionTargetBank]);
        transitionTargetBank = -1;
        transitionTotalFrames = 0;
        transitionRemainingFrames = 0;
    }
    framesUntilStateFlush = 128;
    return PEQ_OK;
}

} // namespace soundscaper::peq
