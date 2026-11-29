// SPDX-License-Identifier: AGPL-3.0-only

#include "parametric_eq_processor.h"

#include <cmath>

namespace soundscaper::peq {
namespace {
struct ComplexValue {
    double real;
    double imaginary;
};

ComplexValue Multiply(ComplexValue first, ComplexValue second)
{
    return {
        first.real * second.real - first.imaginary * second.imaginary,
        first.real * second.imaginary + first.imaginary * second.real
    };
}

ComplexValue Divide(ComplexValue numerator, ComplexValue denominator)
{
    const double scale = denominator.real * denominator.real
        + denominator.imaginary * denominator.imaginary;
    if (!(scale > 0.0) || !IsFinite(scale)) {
        return { 0.0, 0.0 };
    }
    return {
        (numerator.real * denominator.real
            + numerator.imaginary * denominator.imaginary) / scale,
        (numerator.imaginary * denominator.real
            - numerator.real * denominator.imaginary) / scale
    };
}

ComplexValue SectionResponse(const TptValues& values, double omega)
{
    /* Evaluate the normalized trapezoidal-SVF transfer directly.  This avoids
       reconstructing cancellation-prone direct-form endpoint sums. */
    const double x = std::tan(0.5 * omega) / values.g;
    if (std::fabs(x) <= 1.0) {
        const double square = x * x;
        return Divide(
            { values.m2 - values.m0 * square, values.m1 * x },
            { 1.0 - square, values.k * x });
    }
    const double inverse = 1.0 / x;
    const double square = inverse * inverse;
    return Divide(
        { -values.m0 + values.m2 * square, values.m1 * inverse },
        { -1.0 + square, values.k * inverse });
}

ComplexValue BankResponse(int sampleRateHz, const Bank& bank, double frequencyHz)
{
    const double omega = 2.0 * kPi * frequencyHz
        / static_cast<double>(sampleRateHz);
    ComplexValue response { 1.0, 0.0 };
    for (int bandIndex = 0; bandIndex < bank.bandCount; ++bandIndex) {
        const Band& band = bank.bands[bandIndex];
        if (band.exactIdentity) {
            continue;
        }
        ComplexValue bandResponse { 1.0, 0.0 };
        for (int offset = 0; offset < band.sectionCount; ++offset) {
            bandResponse = Multiply(
                bandResponse,
                SectionResponse(
                    bank.sections[band.firstSection + offset].current,
                    omega));
        }
        bandResponse.real = 1.0 + band.wet * (bandResponse.real - 1.0);
        bandResponse.imaginary *= band.wet;
        response = Multiply(response, bandResponse);
    }
    const double gain = std::exp(kDecibelsToNaturalLog * bank.outputGainDb);
    response.real *= gain;
    response.imaginary *= gain;
    return response;
}
}

double Processor::responseDb(int configuration, double frequencyHz) const
{
    if (channels == 0 || !IsFinite(frequencyHz)
        || frequencyHz < 0.0
        || frequencyHz > static_cast<double>(sampleRateHz) * 0.5
        || (configuration != PEQ_CONFIGURATION_ACTIVE
            && configuration != PEQ_CONFIGURATION_STAGING)) {
        return std::nan("");
    }
    const Bank& bank = configuration == PEQ_CONFIGURATION_ACTIVE
        ? banks[activeBank]
        : banks[stagingBankIndex()];
    if ((configuration == PEQ_CONFIGURATION_ACTIVE && !bank.valid)
        || (configuration == PEQ_CONFIGURATION_STAGING
            && !IsCompleteConfiguration(bank))) {
        return std::nan("");
    }
    const ComplexValue response = BankResponse(sampleRateHz, bank, frequencyHz);
    const double magnitudeSquared = response.real * response.real
        + response.imaginary * response.imaginary;
    return 10.0 * std::log10(
        magnitudeSquared > kMinimumResponseMagnitudeSquared
            ? magnitudeSquared
            : kMinimumResponseMagnitudeSquared);
}

} // namespace soundscaper::peq
