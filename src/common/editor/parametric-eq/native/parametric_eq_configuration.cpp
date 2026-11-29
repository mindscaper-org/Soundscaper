// SPDX-License-Identifier: AGPL-3.0-only

#include "parametric_eq_processor.h"

#include <cmath>

namespace soundscaper::peq {
namespace {
void CancelBankSmoothing(Bank& bank)
{
    bank.smoothTotalFrames = 0;
    bank.smoothRemainingFrames = 0;
    bank.semanticSliceRemainingFrames = 0;
    bank.semanticBandsActive = false;
    bank.outputSemanticActive = false;
    bank.outputGainDb = bank.outputGainTargetDb;
    bank.outputGainStepDb = 0.0;
    UpdateOutputGainCache(bank);
    for (int section = 0; section < bank.sectionCount; ++section) {
        bank.sections[section].current = bank.sections[section].finalTarget;
        bank.sections[section].target = bank.sections[section].finalTarget;
        bank.sections[section].step = {};
        UpdateSectionCache(bank.sections[section]);
    }
    for (int band = 0; band < bank.bandCount; ++band) {
        Band& value = bank.bands[band];
        value.log2Frequency = value.targetLog2Frequency;
        value.logQ = value.targetLogQ;
        value.gainDb = value.targetGainDb;
        value.semanticActive = false;
        value.finishAfterSlice = false;
        value.exactIdentity = bank.semanticConfiguration
            && IsGainBandType(value.type) && value.gainDb == 0.0;
        value.wet = value.wetTarget;
        value.wetStart = value.wetTarget;
        value.wetTotalFrames = 0;
        value.wetRemainingFrames = 0;
    }
}

bool HasSameTopology(const Bank& first, const Bank& second)
{
    if (first.bandCount != second.bandCount
        || first.sectionCount != second.sectionCount
        || first.semanticConfiguration != second.semanticConfiguration) {
        return false;
    }
    for (int band = 0; band < first.bandCount; ++band) {
        if (first.bands[band].firstSection != second.bands[band].firstSection
            || first.bands[band].sectionCount != second.bands[band].sectionCount
            || (first.semanticConfiguration
                && (first.bands[band].type != second.bands[band].type
                    || first.bands[band].slopeDbPerOctave
                        != second.bands[band].slopeDbPerOctave))) {
            return false;
        }
    }
    return true;
}

} // namespace

bool IsCompleteConfiguration(const Bank& bank)
{
    if (!bank.building || bank.bandCount < 0 || bank.bandCount > kMaximumBands
        || bank.sectionCount < 0 || bank.sectionCount > kMaximumSections) {
        return false;
    }
    if ((bank.bandCount == 0) != (bank.sectionCount == 0)) {
        return false;
    }
    int expectedSection = 0;
    for (int bandIndex = 0; bandIndex < bank.bandCount; ++bandIndex) {
        const Band& band = bank.bands[bandIndex];
        if (!band.configured || band.firstSection != expectedSection
            || band.sectionCount < 1
            || band.sectionCount > kMaximumSectionsPerBand
            || !IsFinite(band.wetTarget)
            || band.wetTarget < 0.0 || band.wetTarget > 1.0
            || (bank.semanticConfiguration && !band.semanticConfigured)) {
            return false;
        }
        expectedSection += band.sectionCount;
    }
    if (expectedSection != bank.sectionCount) {
        return false;
    }
    for (int section = 0; section < bank.sectionCount; ++section) {
        if (!bank.sections[section].configured
            || !IsValidTpt(bank.sections[section].target)) {
            return false;
        }
    }
    return IsFinite(bank.outputGainTargetDb)
        && std::fabs(bank.outputGainTargetDb) <= kMaximumOutputGainDb;
}
bool Processor::finalizeSemanticConfiguration(Bank& bank) const
{
    if (!bank.semanticConfiguration || !bank.building) {
        return !bank.semanticConfiguration;
    }
    int firstSection = 0;
    for (int bandIndex = 0; bandIndex < bank.bandCount; ++bandIndex) {
        Band& band = bank.bands[bandIndex];
        if (!band.semanticConfigured) {
            return false;
        }
        const int sectionCount = SectionCountForBand(
            band.type, band.slopeDbPerOctave);
        if (sectionCount < 1 || sectionCount > kMaximumSectionsPerBand
            || firstSection + sectionCount > kMaximumSections) {
            return false;
        }
        band.firstSection = firstSection;
        band.sectionCount = sectionCount;
        band.configured = true;
        TptValues designed[kMaximumSectionsPerBand] {};
        if (!DesignBandAt(
                sampleRateHz, band,
                band.targetLog2Frequency,
                band.targetGainDb,
                band.targetLogQ,
                designed)) {
            return false;
        }
        for (int offset = 0; offset < sectionCount; ++offset) {
            TptSection& section = bank.sections[firstSection + offset];
            section.current = designed[offset];
            section.target = designed[offset];
            section.finalTarget = designed[offset];
            section.step = {};
            UpdateSectionCache(section);
            section.configured = true;
        }
        band.log2Frequency = band.targetLog2Frequency;
        band.logQ = band.targetLogQ;
        band.gainDb = band.targetGainDb;
        band.semanticActive = false;
        band.finishAfterSlice = false;
        band.exactIdentity = IsGainBandType(band.type) && band.gainDb == 0.0;
        firstSection += sectionCount;
    }
    bank.sectionCount = firstSection;
    return (bank.bandCount == 0) == (bank.sectionCount == 0);
}

int Processor::initialize(int sampleRate, int channelCount)
{
    if (sampleRate < 8000 || sampleRate > 768000
        || channelCount < 1 || channelCount > kMaximumChannels) {
        return PEQ_ERROR_INVALID_ARGUMENT;
    }
    sampleRateHz = sampleRate;
    channels = channelCount;
    activeBank = 0;
    transitionTargetBank = -1;
    transitionTotalFrames = 0;
    transitionRemainingFrames = 0;
    framesUntilStateFlush = 128;
    smoothingRetention = std::exp(
        -1.0 / (kSmoothingTimeSeconds * static_cast<double>(sampleRate)));
    designIntervalRetention = std::exp(
        -static_cast<double>(kDesignIntervalFrames)
        / (kSmoothingTimeSeconds * static_cast<double>(sampleRate)));
    for (int bankIndex = 0; bankIndex < 2; ++bankIndex) {
        Bank& bank = banks[bankIndex];
        bank.bandCount = 0;
        bank.sectionCount = 0;
        bank.outputGainDb = 0.0;
        bank.outputGainTargetDb = 0.0;
        bank.outputGainStepDb = 0.0;
        bank.outputGain = 1.0;
        bank.smoothTotalFrames = 0;
        bank.smoothRemainingFrames = 0;
        bank.semanticSliceRemainingFrames = 0;
        bank.semanticBandsActive = false;
        bank.outputSemanticActive = false;
        bank.semanticConfiguration = false;
        bank.building = false;
        bank.valid = false;
        ResetBankState(bank);
    }
    return PEQ_OK;
}

int Processor::beginConfiguration(
    int bandCount,
    int sectionCount,
    double outputGainDb)
{
    if (channels == 0) {
        return PEQ_ERROR_NOT_INITIALIZED;
    }
    if (transitionTargetBank >= 0) {
        return PEQ_ERROR_BUSY;
    }
    if (bandCount < 0 || bandCount > kMaximumBands
        || sectionCount < 0 || sectionCount > kMaximumSections
        || (bandCount == 0) != (sectionCount == 0)
        || !IsFinite(outputGainDb)
        || std::fabs(outputGainDb) > kMaximumOutputGainDb) {
        return PEQ_ERROR_INVALID_ARGUMENT;
    }
    Bank& bank = banks[stagingBankIndex()];
    bank.bandCount = bandCount;
    bank.sectionCount = sectionCount;
    bank.outputGainDb = outputGainDb;
    bank.outputGainTargetDb = outputGainDb;
    bank.outputGainStepDb = 0.0;
    UpdateOutputGainCache(bank);
    bank.smoothTotalFrames = 0;
    bank.smoothRemainingFrames = 0;
    bank.semanticSliceRemainingFrames = 0;
    bank.semanticBandsActive = false;
    bank.outputSemanticActive = false;
    bank.semanticConfiguration = false;
    bank.building = true;
    bank.valid = false;
    for (int band = 0; band < kMaximumBands; ++band) {
        bank.bands[band].configured = false;
    }
    for (int section = 0; section < kMaximumSections; ++section) {
        bank.sections[section].configured = false;
    }
    return PEQ_OK;
}

int Processor::setBand(
    int bandIndex,
    int firstSection,
    int sectionCount,
    double wet)
{
    if (channels == 0) {
        return PEQ_ERROR_NOT_INITIALIZED;
    }
    if (transitionTargetBank >= 0) {
        return PEQ_ERROR_BUSY;
    }
    Bank& bank = banks[stagingBankIndex()];
    if (!bank.building || bandIndex < 0 || bandIndex >= bank.bandCount
        || firstSection < 0 || sectionCount < 1
        || sectionCount > kMaximumSectionsPerBand
        || firstSection + sectionCount > bank.sectionCount
        || !IsFinite(wet) || wet < 0.0 || wet > 1.0) {
        return PEQ_ERROR_INVALID_ARGUMENT;
    }
    Band& band = bank.bands[bandIndex];
    band.firstSection = firstSection;
    band.sectionCount = sectionCount;
    band.wet = wet;
    band.wetStart = wet;
    band.wetTarget = wet;
    band.wetTotalFrames = 0;
    band.wetRemainingFrames = 0;
    band.semanticConfigured = false;
    band.semanticActive = false;
    band.finishAfterSlice = false;
    band.exactIdentity = false;
    band.configured = true;
    return PEQ_OK;
}

int Processor::setSection(
    int sectionIndex,
    double g,
    double k,
    double m0,
    double m1,
    double m2)
{
    if (channels == 0) {
        return PEQ_ERROR_NOT_INITIALIZED;
    }
    if (transitionTargetBank >= 0) {
        return PEQ_ERROR_BUSY;
    }
    Bank& bank = banks[stagingBankIndex()];
    const TptValues values { g, k, m0, m1, m2 };
    if (!bank.building || sectionIndex < 0
        || sectionIndex >= bank.sectionCount || !IsValidTpt(values)) {
        return PEQ_ERROR_INVALID_ARGUMENT;
    }
    TptSection& section = bank.sections[sectionIndex];
    section.current = values;
    section.target = values;
    section.finalTarget = values;
    section.step = {};
    UpdateSectionCache(section);
    section.configured = true;
    return PEQ_OK;
}

int Processor::beginSemanticConfiguration(int bandCount, double outputGainDb)
{
    if (channels == 0) {
        return PEQ_ERROR_NOT_INITIALIZED;
    }
    if (transitionTargetBank >= 0) {
        return PEQ_ERROR_BUSY;
    }
    if (bandCount < 0 || bandCount > kMaximumBands
        || !IsFinite(outputGainDb)
        || std::fabs(outputGainDb) > kMaximumOutputGainDb) {
        return PEQ_ERROR_INVALID_ARGUMENT;
    }
    Bank& bank = banks[stagingBankIndex()];
    bank.bandCount = bandCount;
    bank.sectionCount = 0;
    bank.outputGainDb = outputGainDb;
    bank.outputGainTargetDb = outputGainDb;
    bank.outputGainStepDb = 0.0;
    UpdateOutputGainCache(bank);
    bank.smoothTotalFrames = 0;
    bank.smoothRemainingFrames = 0;
    bank.semanticSliceRemainingFrames = 0;
    bank.semanticBandsActive = false;
    bank.outputSemanticActive = false;
    bank.semanticConfiguration = true;
    bank.building = true;
    bank.valid = false;
    for (int band = 0; band < kMaximumBands; ++band) {
        bank.bands[band].configured = false;
        bank.bands[band].semanticConfigured = false;
        bank.bands[band].semanticActive = false;
        bank.bands[band].finishAfterSlice = false;
    }
    for (int section = 0; section < kMaximumSections; ++section) {
        bank.sections[section].configured = false;
    }
    return PEQ_OK;
}

int Processor::setSemanticBand(
    int bandIndex,
    int type,
    int slopeDbPerOctave,
    double frequencyHz,
    double gainDb,
    double q,
    double wet)
{
    if (channels == 0) {
        return PEQ_ERROR_NOT_INITIALIZED;
    }
    if (transitionTargetBank >= 0) {
        return PEQ_ERROR_BUSY;
    }
    Bank& bank = banks[stagingBankIndex()];
    if (!bank.building || !bank.semanticConfiguration
        || bandIndex < 0 || bandIndex >= bank.bandCount
        || !IsValidBandType(type)
        || (slopeDbPerOctave != 12 && slopeDbPerOctave != 24
            && slopeDbPerOctave != 36 && slopeDbPerOctave != 48)
        || !IsFinite(frequencyHz) || frequencyHz < 10.0 || frequencyHz > 24000.0
        || !IsFinite(gainDb) || gainDb < -24.0 || gainDb > 24.0
        || !IsFinite(q) || q < 0.1 || q > 30.0
        || !IsFinite(wet) || wet < 0.0 || wet > 1.0) {
        return PEQ_ERROR_INVALID_ARGUMENT;
    }
    Band& band = bank.bands[bandIndex];
    band.type = type;
    band.slopeDbPerOctave = slopeDbPerOctave;
    band.targetLog2Frequency = std::log2(frequencyHz);
    band.targetLogQ = std::log(q);
    band.targetGainDb = gainDb;
    band.wet = wet;
    band.wetStart = wet;
    band.wetTarget = wet;
    band.wetTotalFrames = 0;
    band.wetRemainingFrames = 0;
    band.semanticConfigured = true;
    band.configured = false;
    return PEQ_OK;
}

int Processor::commitConfiguration(int mode, int transitionFrames)
{
    if (channels == 0) {
        return PEQ_ERROR_NOT_INITIALIZED;
    }
    if (transitionTargetBank >= 0) {
        return PEQ_ERROR_BUSY;
    }
    if (mode < PEQ_COMMIT_IMMEDIATE || mode > PEQ_COMMIT_CROSSFADE
        || transitionFrames < 0
        || transitionFrames > kMaximumTransitionFrames) {
        return PEQ_ERROR_INVALID_ARGUMENT;
    }
    const int stagingIndex = stagingBankIndex();
    Bank& staging = banks[stagingIndex];
    if (!finalizeSemanticConfiguration(staging)
        || !IsCompleteConfiguration(staging)) {
        return PEQ_ERROR_INVALID_CONFIGURATION;
    }
    staging.building = false;
    staging.valid = true;
    if (mode == PEQ_COMMIT_IMMEDIATE
        || transitionFrames == 0
        || !banks[activeBank].valid) {
        CancelBankSmoothing(staging);
        ResetBankState(staging);
        activeBank = stagingIndex;
        return PEQ_OK;
    }
    Bank& active = banks[activeBank];
    if (mode == PEQ_COMMIT_SMOOTH) {
        if (!HasSameTopology(active, staging)) {
            staging.building = true;
            return PEQ_ERROR_INVALID_CONFIGURATION;
        }
        const int bypassFrames = (sampleRateHz + 50) / 100;
        if (active.semanticConfiguration) {
            active.smoothTotalFrames = 0;
            active.smoothRemainingFrames = 0;
            active.semanticSliceRemainingFrames = 0;
            active.semanticBandsActive = false;
            active.outputGainTargetDb = staging.outputGainTargetDb;
            active.outputGainStepDb = 0.0;
            active.outputSemanticActive = active.outputGainDb
                != active.outputGainTargetDb;
            for (int band = 0; band < active.bandCount; ++band) {
                Band& activeBand = active.bands[band];
                const Band& stagingBand = staging.bands[band];
                activeBand.targetLog2Frequency = stagingBand.targetLog2Frequency;
                activeBand.targetLogQ = stagingBand.targetLogQ;
                activeBand.targetGainDb = stagingBand.targetGainDb;
                activeBand.semanticActive = activeBand.log2Frequency
                        != activeBand.targetLog2Frequency
                    || activeBand.logQ != activeBand.targetLogQ
                    || activeBand.gainDb != activeBand.targetGainDb;
                activeBand.finishAfterSlice = false;
                activeBand.exactIdentity = !activeBand.semanticActive
                    && IsGainBandType(activeBand.type)
                    && activeBand.gainDb == 0.0;
                active.semanticBandsActive = active.semanticBandsActive
                    || activeBand.semanticActive;
                const double wetTarget = stagingBand.wetTarget;
                if (activeBand.wetTarget != wetTarget) {
                    activeBand.wetStart = activeBand.wet;
                    activeBand.wetTarget = wetTarget;
                    activeBand.wetTotalFrames = bypassFrames;
                    activeBand.wetRemainingFrames = bypassFrames;
                }
                for (int offset = 0; offset < activeBand.sectionCount; ++offset) {
                    TptSection& activeSection = active.sections[
                        activeBand.firstSection + offset];
                    const TptSection& stagingSection = staging.sections[
                        stagingBand.firstSection + offset];
                    activeSection.target = activeSection.current;
                    activeSection.finalTarget = stagingSection.finalTarget;
                    activeSection.step = {};
                }
            }
            return PEQ_OK;
        }
        const int defaultParameterFrames = (sampleRateHz + 100) / 200;
        const int parameterFrames = transitionFrames < defaultParameterFrames
            ? transitionFrames
            : defaultParameterFrames;
        active.smoothTotalFrames = parameterFrames;
        active.smoothRemainingFrames = parameterFrames;
        active.outputGainTargetDb = staging.outputGainTargetDb;
        active.outputGainStepDb = (active.outputGainTargetDb - active.outputGainDb)
            / static_cast<double>(parameterFrames);
        for (int band = 0; band < active.bandCount; ++band) {
            Band& activeBand = active.bands[band];
            const double wetTarget = staging.bands[band].wetTarget;
            if (activeBand.wetTarget != wetTarget) {
                activeBand.wetStart = activeBand.wet;
                activeBand.wetTarget = wetTarget;
                activeBand.wetTotalFrames = bypassFrames;
                activeBand.wetRemainingFrames = bypassFrames;
            }
        }
        for (int section = 0; section < active.sectionCount; ++section) {
            active.sections[section].target = staging.sections[section].target;
            active.sections[section].finalTarget = staging.sections[section].target;
            active.sections[section].step = DifferencePerFrame(
                active.sections[section].target,
                active.sections[section].current,
                parameterFrames);
        }
        return PEQ_OK;
    }
    CancelBankSmoothing(staging);
    ResetBankState(staging);
    transitionTargetBank = stagingIndex;
    transitionTotalFrames = transitionFrames;
    transitionRemainingFrames = transitionFrames;
    return PEQ_OK;
}

} // namespace soundscaper::peq
