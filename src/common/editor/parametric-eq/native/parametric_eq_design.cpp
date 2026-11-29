// SPDX-License-Identifier: AGPL-3.0-only

#include "parametric_eq_processor.h"

#include <cmath>

namespace soundscaper::peq {
namespace {
struct BiquadValues {
    double b0;
    double b1;
    double b2;
    double a1;
    double a2;
    double d0;
    double dpi;
    double n0;
    double npi;
};

struct DenominatorValues {
    double a1;
    double a2;
    double d0;
    double dpi;
};

bool IsValidBiquad(const BiquadValues& values)
{
    if (!IsBoundedCoefficient(values.b0)
        || !IsBoundedCoefficient(values.b1)
        || !IsBoundedCoefficient(values.b2)
        || !IsBoundedCoefficient(values.a1)
        || !IsBoundedCoefficient(values.a2)
        || !IsBoundedCoefficient(values.d0)
        || !IsBoundedCoefficient(values.dpi)
        || !IsBoundedCoefficient(values.n0)
        || !IsBoundedCoefficient(values.npi)
        || !(values.d0 > 0.0) || !(values.dpi > 0.0)) {
        return false;
    }
    return values.a2 < 1.0
        && values.a2 > std::fabs(values.a1) - 1.0;
}

DenominatorValues MappedDenominator(double w0, double damping)
{
    if (damping <= 1.0) {
        const double radius = std::exp(-damping * w0);
        const double theta = std::sqrt(
            damping < 1.0 ? 1.0 - damping * damping : 0.0) * w0;
        const double oneMinusRadius = -std::expm1(-damping * w0);
        const double sinHalf = std::sin(theta * 0.5);
        const double cosHalf = std::cos(theta * 0.5);
        return {
            -2.0 * radius * std::cos(theta),
            radius * radius,
            oneMinusRadius * oneMinusRadius
                + 4.0 * radius * sinHalf * sinHalf,
            oneMinusRadius * oneMinusRadius
                + 4.0 * radius * cosHalf * cosHalf
        };
    }
    const double spread = std::sqrt(damping * damping - 1.0);
    const double exponent1 = (-damping + spread) * w0;
    const double exponent2 = (-damping - spread) * w0;
    const double pole1 = std::exp(exponent1);
    const double pole2 = std::exp(exponent2);
    return {
        -(pole1 + pole2),
        pole1 * pole2,
        (-std::expm1(exponent1)) * (-std::expm1(exponent2)),
        (1.0 + pole1) * (1.0 + pole2)
    };
}

bool InvertBiquad(const BiquadValues& input, BiquadValues& output)
{
    const double scale = input.b0;
    if (!IsFinite(scale) || std::fabs(scale) < 1e-18) {
        return false;
    }
    output = {
        1.0 / scale,
        input.a1 / scale,
        input.a2 / scale,
        input.b1 / scale,
        input.b2 / scale,
        input.n0 / scale,
        input.npi / scale,
        input.d0 / scale,
        input.dpi / scale
    };
    return IsValidBiquad(output);
}

bool DesignIdentityWithMatchedPoles(int sampleRateHz, double frequencyHz, BiquadValues& output)
{
    const double scaledFrequency = Clamp(
        frequencyHz / static_cast<double>(sampleRateHz), 1e-8, 0.49);
    const DenominatorValues denominator = MappedDenominator(
        2.0 * kPi * scaledFrequency, 1.0 / std::sqrt(2.0));
    output = {
        1.0,
        denominator.a1,
        denominator.a2,
        denominator.a1,
        denominator.a2,
        denominator.d0,
        denominator.dpi,
        denominator.d0,
        denominator.dpi
    };
    return IsValidBiquad(output);
}

bool DesignMatchedSection(
    int sampleRateHz,
    int type,
    double frequencyHz,
    double qValue,
    double gainDb,
    BiquadValues& output)
{
    if (type == PEQ_BAND_PEAKING && gainDb < 0.0) {
        BiquadValues positive {};
        return DesignMatchedSection(sampleRateHz, type, frequencyHz, qValue, -gainDb, positive)
            && InvertBiquad(positive, output);
    }
    const double scaledFrequency = Clamp(
        frequencyHz / static_cast<double>(sampleRateHz), 1e-8, 0.49);
    const double w0 = 2.0 * kPi * scaledFrequency;
    const double userQ = qValue > 0.01 ? qValue : 0.01;
    const double sqrtGain = std::pow(10.0, gainDb / 40.0);
    const double inverseTwoQ = 0.5 / userQ;
    const double designQ = type == PEQ_BAND_PEAKING
        ? userQ * sqrtGain
        : userQ;
    const double poleDamping = type == PEQ_BAND_PEAKING
        ? inverseTwoQ / sqrtGain
        : inverseTwoQ;
    const DenominatorValues denominator = MappedDenominator(w0, poleDamping);
    const double a1 = denominator.a1;
    const double a2 = denominator.a2;
    const double d0 = denominator.d0;
    const double dpi = denominator.dpi;
    const double sinHalf = std::sin(w0 * 0.5);
    const double p1 = sinHalf * sinHalf;
    const double p0 = 1.0 - p1;
    const double p2 = 4.0 * p0 * p1;
    const double A0 = d0 * d0;
    const double A1 = dpi * dpi;
    const double A2 = -4.0 * a2;
    double b0 = 0.0;
    double b1 = 0.0;
    double b2 = 0.0;

    if (type == PEQ_BAND_LOWPASS) {
        const double R1 = (A0 * p0 + A1 * p1 + A2 * p2)
            * designQ * designQ;
        const double B0 = A0;
        const double B1 = (R1 - B0 * p0) / p1;
        b0 = 0.5 * (std::sqrt(B0) + std::sqrt(B1 > 0.0 ? B1 : 0.0));
        b1 = std::sqrt(B0) - b0;
    } else if (type == PEQ_BAND_HIGHPASS) {
        const double value = A0 * p0 + A1 * p1 + A2 * p2;
        b0 = std::sqrt(value > 0.0 ? value : 0.0)
            * designQ / (4.0 * p1);
        b1 = -2.0 * b0;
        b2 = b0;
    } else if (type == PEQ_BAND_AUDITION_BANDPASS) {
        const double R1 = A0 * p0 + A1 * p1 + A2 * p2;
        const double R2 = -A0 + A1 + 4.0 * (p0 - p1) * A2;
        const double B2 = (R1 - R2 * p1) / (4.0 * p1 * p1);
        const double B1 = R2 + 4.0 * (p1 - p0) * B2;
        b1 = -0.5 * std::sqrt(B1 > 0.0 ? B1 : 0.0);
        const double rootValue = B2 + 0.25 * B1;
        b0 = 0.5 * (std::sqrt(rootValue > 0.0 ? rootValue : 0.0) - b1);
        b2 = -b0 - b1;
    } else if (type == PEQ_BAND_NOTCH) {
        const double scale = d0 / (4.0 * p1);
        b0 = scale;
        b1 = -2.0 * std::cos(w0) * scale;
        b2 = scale;
    } else if (type == PEQ_BAND_PEAKING) {
        const double G2 = sqrtGain * sqrtGain * sqrtGain * sqrtGain;
        const double R1 = (A0 * p0 + A1 * p1 + A2 * p2) * G2;
        const double R2 = (-A0 + A1 + 4.0 * (p0 - p1) * A2) * G2;
        const double B0 = A0;
        const double B2 = (R1 - R2 * p1 - B0) / (4.0 * p1 * p1);
        const double B1 = R2 + B0 + 4.0 * (p1 - p0) * B2;
        const double W = 0.5 * (
            std::sqrt(B0) + std::sqrt(B1 > 0.0 ? B1 : 0.0));
        const double rootValue = W * W + B2;
        b0 = 0.5 * (W + std::sqrt(rootValue > 0.0 ? rootValue : 0.0));
        b1 = 0.5 * (
            std::sqrt(B0) - std::sqrt(B1 > 0.0 ? B1 : 0.0));
        b2 = -B2 / (4.0 * b0);
    } else {
        return false;
    }

    double n0;
    double npi;
    if (type == PEQ_BAND_PEAKING) {
        n0 = d0;
        npi = b0 - b1 + b2;
    } else if (type == PEQ_BAND_LOWPASS) {
        n0 = d0;
        npi = b0 - b1 + b2;
    } else if (type == PEQ_BAND_HIGHPASS) {
        n0 = 0.0;
        npi = 4.0 * b0;
    } else if (type == PEQ_BAND_AUDITION_BANDPASS) {
        n0 = 0.0;
        npi = -2.0 * b1;
    } else {
        n0 = d0;
        npi = 4.0 * p0 * (d0 / (4.0 * p1));
    }
    output = { b0, b1, b2, a1, a2, d0, dpi, n0, npi };
    return IsValidBiquad(output);
}

void ShelfMatch(
    double fc4,
    double frequency,
    double gain,
    double inverseGain,
    double& magnitudeSquared,
    double& phi)
{
    const double square = frequency * frequency;
    const double fourth = square * square;
    const double sine = std::sin(0.5 * kPi * frequency);
    magnitudeSquared = (fc4 + fourth * gain)
        / (fc4 + fourth * inverseGain);
    phi = sine * sine;
}

bool DesignMatchedShelf(
    int sampleRateHz,
    int type,
    double frequencyHz,
    double gainDb,
    BiquadValues& output)
{
    if (gainDb < 0.0) {
        BiquadValues positive {};
        return DesignMatchedShelf(sampleRateHz, type, frequencyHz, -gainDb, positive)
            && InvertBiquad(positive, output);
    }
    if (gainDb == 0.0) {
        return DesignIdentityWithMatchedPoles(sampleRateHz, frequencyHz, output);
    }
    const double fc = Clamp(
        frequencyHz / (0.5 * static_cast<double>(sampleRateHz)), 2e-8, 0.98);
    const double gain = std::pow(10.0, gainDb / 20.0);
    const bool lowShelf = type == PEQ_BAND_LOWSHELF;
    const double g = lowShelf ? 1.0 / gain : gain;
    const double inverseGain = 1.0 / g;
    const double fc2 = fc * fc;
    const double fc4 = fc2 * fc2;
    const double hNyquist = (fc4 + g) / (fc4 + inverseGain);
    const double f1 = fc / std::sqrt(0.160 + 1.543 * fc2);
    const double f2 = fc / std::sqrt(0.947 + 3.806 * fc2);
    double h1;
    double phi1;
    double h2;
    double phi2;
    ShelfMatch(fc4, f1, g, inverseGain, h1, phi1);
    ShelfMatch(fc4, f2, g, inverseGain, h2, phi2);
    const double d1 = (h1 - 1.0) * (1.0 - phi1);
    const double d2 = (h2 - 1.0) * (1.0 - phi2);
    const double c11 = -phi1 * d1;
    const double c12 = phi1 * phi1 * (hNyquist - h1);
    const double c21 = -phi2 * d2;
    const double c22 = phi2 * phi2 * (hNyquist - h2);
    const double determinant = c11 * c22 - c12 * c21;
    const double determinantScale = std::fabs(c11 * c22)
        + std::fabs(c12 * c21);
    if (!IsFinite(determinant) || !IsFinite(determinantScale)
        || determinantScale == 0.0
        || std::fabs(determinant) / determinantScale < 1e-12) {
        return false;
    }
    const double alpha1 = (c22 * d1 - c12 * d2) / determinant;
    const double AA1 = (c11 * d2 - d1 * c21) / determinant;
    const double BB1 = hNyquist * AA1;
    const double AA2 = 0.25 * (alpha1 - AA1);
    const double BB2 = 0.25 * (alpha1 - BB1);
    const double sqrtAA1 = std::sqrt(AA1 > 0.0 ? AA1 : 0.0);
    const double sqrtBB1 = std::sqrt(BB1 > 0.0 ? BB1 : 0.0);
    const double v = 0.5 * (1.0 + sqrtAA1);
    const double w = 0.5 * (1.0 + sqrtBB1);
    const double aRoot = v * v + AA2;
    const double a0 = 0.5 * (v + std::sqrt(aRoot > 0.0 ? aRoot : 0.0));
    const double inverseA0 = 1.0 / a0;
    const double a1 = (1.0 - v) * inverseA0;
    const double a2 = -0.25 * AA2 * inverseA0 * inverseA0;
    double b0;
    double b1;
    double b2;
    const double bRoot = w * w + BB2;
    if (lowShelf) {
        const double gainInverseA0 = inverseGain * inverseA0;
        b0 = 0.5 * (w + std::sqrt(bRoot > 0.0 ? bRoot : 0.0));
        b1 = (1.0 - w) * gainInverseA0;
        b2 = (-0.25 * BB2 / b0) * gainInverseA0;
        b0 *= gainInverseA0;
    } else {
        b0 = 0.5 * (w + std::sqrt(bRoot > 0.0 ? bRoot : 0.0)) * inverseA0;
        b1 = (1.0 - w) * inverseA0;
        b2 = (-0.25 * BB2 / b0) * inverseA0 * inverseA0;
    }
    const double endpointFactor = lowShelf ? inverseGain : 1.0;
    output = {
        b0,
        b1,
        b2,
        a1,
        a2,
        inverseA0,
        sqrtAA1 * inverseA0,
        endpointFactor * inverseA0,
        endpointFactor * sqrtBB1 * inverseA0
    };
    return IsValidBiquad(output);
}

bool BiquadToTpt(const BiquadValues& values, TptValues& output)
{
    if (!IsValidBiquad(values)) {
        return false;
    }
    const double root = std::sqrt(values.d0 * values.dpi);
    output = {
        std::sqrt(values.d0 / values.dpi),
        2.0 * (1.0 - values.a2) / root,
        values.npi / values.dpi,
        2.0 * (values.b0 - values.b2) / root,
        values.n0 / values.d0
    };
    return output.g > 0.0 && output.k > 0.0
        && IsBoundedCoefficient(output.g)
        && IsBoundedCoefficient(output.k)
        && IsBoundedCoefficient(output.m0)
        && IsBoundedCoefficient(output.m1)
        && IsBoundedCoefficient(output.m2);
}
}

bool DesignBandAt(
    int sampleRateHz,
    const Band& band,
    double log2Frequency,
    double gainDb,
    double logQ,
    TptValues output[kMaximumSectionsPerBand])
{
    const double requestedFrequency = std::exp2(log2Frequency);
    const double frequencyHz = Clamp(
        requestedFrequency, 10.0,
        0.49 * static_cast<double>(sampleRateHz) < 24000.0
            ? 0.49 * static_cast<double>(sampleRateHz)
            : 24000.0);
    const double q = std::exp(logQ);
    const int sectionCount = SectionCountForBand(
        band.type, band.slopeDbPerOctave);
    for (int section = 0; section < sectionCount; ++section) {
        BiquadValues biquad {};
        bool designed;
        if (band.type == PEQ_BAND_LOWSHELF
            || band.type == PEQ_BAND_HIGHSHELF) {
            designed = DesignMatchedShelf(
                sampleRateHz, band.type, frequencyHz, gainDb, biquad);
        } else {
            double sectionQ = q;
            if (band.type == PEQ_BAND_HIGHPASS
                || band.type == PEQ_BAND_LOWPASS) {
                const int order = sectionCount * 2;
                sectionQ = 1.0 / (2.0 * std::cos(
                    (2.0 * static_cast<double>(section + 1) - 1.0)
                    * kPi / (2.0 * static_cast<double>(order))));
            }
            designed = DesignMatchedSection(
                sampleRateHz, band.type, frequencyHz, sectionQ, gainDb, biquad);
        }
        if (!designed || !BiquadToTpt(biquad, output[section])) {
            return false;
        }
    }
    return true;
}

} // namespace soundscaper::peq
