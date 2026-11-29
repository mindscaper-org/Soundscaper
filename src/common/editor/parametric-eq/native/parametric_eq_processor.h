// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "parametric_eq_wasm.h"

#include <cmath>

namespace soundscaper::peq {
inline constexpr int kAbiVersion = 2;
inline constexpr int kLinearMemoryBytes = 1024 * 1024;
inline constexpr int kMaximumBlockSize = 1024;
inline constexpr int kMaximumChannels = 32;
inline constexpr int kMaximumBands = 12;
inline constexpr int kMaximumSections = 48;
inline constexpr int kMaximumSectionsPerBand = 4;
inline constexpr int kMaximumTransitionFrames = 1000000;
inline constexpr int kDesignIntervalFrames = 16;
inline constexpr double kMaximumCoefficient = 1e12;
inline constexpr double kMaximumOutputGainDb = 120.0;
inline constexpr double kStateFlushThreshold = 1e-30;
inline constexpr double kMinimumResponseMagnitudeSquared = 1e-60;
inline constexpr double kSmoothingTimeSeconds = 0.005;
inline constexpr double kSemanticSnapThreshold = 1e-13;
inline constexpr double kPi = 3.14159265358979323846264338327950288;
inline constexpr double kDecibelsToNaturalLog = 0.11512925464970228420089957273422;

inline bool IsFinite(double value)
{
    return std::isfinite(value);
}

inline bool IsBoundedCoefficient(double value)
{
    return IsFinite(value) && std::fabs(value) <= kMaximumCoefficient;
}

inline double Clamp(double value, double minimum, double maximum)
{
    return value < minimum ? minimum : value > maximum ? maximum : value;
}

inline bool IsValidBandType(int type)
{
    return type >= PEQ_BAND_PEAKING && type <= PEQ_BAND_AUDITION_BANDPASS;
}

inline bool IsGainBandType(int type)
{
    return type == PEQ_BAND_PEAKING
        || type == PEQ_BAND_LOWSHELF
        || type == PEQ_BAND_HIGHSHELF;
}

inline int SectionCountForBand(int type, int slopeDbPerOctave)
{
    if (type == PEQ_BAND_HIGHPASS || type == PEQ_BAND_LOWPASS) {
        return slopeDbPerOctave / 12;
    }
    return 1;
}

struct TptValues {
    double g;
    double k;
    double m0;
    double m1;
    double m2;
};

struct TptSection {
    TptValues current {};
    TptValues target {};
    TptValues finalTarget {};
    TptValues step {};
    double inverseDenominator = 1.0;
    double state[kMaximumChannels][2] {};
    bool configured = false;
};

struct Band {
    int firstSection = 0;
    int sectionCount = 0;
    double wet = 1.0;
    double wetStart = 1.0;
    double wetTarget = 1.0;
    int wetTotalFrames = 0;
    int wetRemainingFrames = 0;
    int type = PEQ_BAND_PEAKING;
    int slopeDbPerOctave = 12;
    double log2Frequency = 0.0;
    double targetLog2Frequency = 0.0;
    double logQ = 0.0;
    double targetLogQ = 0.0;
    double gainDb = 0.0;
    double targetGainDb = 0.0;
    bool semanticActive = false;
    bool finishAfterSlice = false;
    bool semanticConfigured = false;
    bool exactIdentity = false;
    bool configured = false;
};

struct Bank {
    TptSection sections[kMaximumSections] {};
    Band bands[kMaximumBands] {};
    int bandCount = 0;
    int sectionCount = 0;
    double outputGainDb = 0.0;
    double outputGainTargetDb = 0.0;
    double outputGainStepDb = 0.0;
    double outputGain = 1.0;
    int smoothTotalFrames = 0;
    int smoothRemainingFrames = 0;
    int semanticSliceRemainingFrames = 0;
    bool semanticBandsActive = false;
    bool outputSemanticActive = false;
    bool semanticConfiguration = false;
    bool building = false;
    bool valid = false;
};


bool DesignBandAt(int sampleRateHz, const Band& band, double log2Frequency,
    double gainDb, double logQ, TptValues* output);
TptValues DifferencePerFrame(const TptValues& target, const TptValues& current, int frames);
bool IsValidTpt(const TptValues&);
bool IsCompleteConfiguration(const Bank&);
void UpdateSectionCache(TptSection&);
void UpdateOutputGainCache(Bank&);
void ResetBankState(Bank&);

// One processor per playback graph insert or standalone WASM instance.
// The host owns the channel buffers and may process in place.
class Processor {
public:
    int initialize(int sampleRate, int channelCount);
    int channelCount() const { return channels; }
    int sampleRate() const { return sampleRateHz; }
    int beginConfiguration(int bandCount, int sectionCount, double outputGainDb);
    int setBand(int index, int firstSection, int sectionCount, double wet);
    int setSection(int index, double g, double k, double m0, double m1, double m2);
    int beginSemanticConfiguration(int bandCount, double outputGainDb);
    int setSemanticBand(int index, int type, int slopeDbPerOctave,
        double frequencyHz, double gainDb, double q, double wet);
    int commitConfiguration(int mode, int transitionFrames);
    bool isTransitioning() const { return transitionTargetBank >= 0; }
    int process(const float* const* input, float* const* output, int firstFrame, int frames, int channelCount);
    int reset();
    double responseDb(int configuration, double frequencyHz) const;

private:
    int stagingBankIndex() const { return 1 - activeBank; }
    bool finalizeSemanticConfiguration(Bank&) const;
    bool prepareSemanticSlice(Bank&) const;
    bool advanceBank(Bank&) const;

    Bank banks[2] {};
    int sampleRateHz = 0;
    int channels = 0;
    int activeBank = 0;
    int transitionTargetBank = -1;
    int transitionTotalFrames = 0;
    int transitionRemainingFrames = 0;
    int framesUntilStateFlush = 128;
    double smoothingRetention = 0.0;
    double designIntervalRetention = 0.0;
};

} // namespace soundscaper::peq
