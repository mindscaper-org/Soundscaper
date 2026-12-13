/* SPDX-License-Identifier: AGPL-3.0-only */
#include "standard_processors.h"
#include <optional>
#include <type_traits>

namespace soundscaper::effects {
namespace {
template <typename Dsp> class TptFilter final : public StandardProcessor {
public:
	TptFilter(const juce::dsp::ProcessSpec &spec, const ParameterValues &values)
		: maximumCutoff(static_cast<float>(spec.sampleRate * 0.45))
	{
		dsp.prepare(spec); configure(values); dsp.reset();
	}
	void process(juce::AudioBuffer<float> &audio, const ParameterValues &values) override
	{
		if (!previous || values[0] != (*previous)[0] || values[1] != (*previous)[1]
			|| (hasResonance && values[2] != (*previous)[2])) configure(values);
		juce::dsp::AudioBlock<float> block(audio); dsp.process(juce::dsp::ProcessContextReplacing<float>(block));
	}
	void reset() override
	{
		dsp.reset();
		previous.reset();
	}
private:
	void configure(const ParameterValues &v)
	{
		if (!previous || v[0] != (*previous)[0]) {
			const int mode = static_cast<int>(std::round(v[0]));
			if constexpr (std::is_same_v<Dsp, juce::dsp::StateVariableTPTFilter<float>>) {
				// The catalog and persisted parameters place High-pass before Band-pass.
				constexpr std::array modes{ Dsp::Type::lowpass, Dsp::Type::highpass, Dsp::Type::bandpass };
				dsp.setType(modes[mode]);
			} else {
				dsp.setType(static_cast<typename Dsp::Type>(mode));
			}
		}
		const float cutoff = std::min(v[1], maximumCutoff);
		if (!previous || cutoff != std::min((*previous)[1], maximumCutoff)) dsp.setCutoffFrequency(cutoff);
		if constexpr (hasResonance) {
			if (!previous || v[2] != (*previous)[2]) dsp.setResonance(v[2]);
		}
		previous = v;
	}
	static constexpr bool hasResonance = requires(Dsp &filter, float value) { filter.setResonance(value); };
	float maximumCutoff;
	std::optional<ParameterValues> previous;
	Dsp dsp;
};

class IirFilter final : public StandardProcessor {
public:
	IirFilter(const juce::dsp::ProcessSpec &spec, const ParameterValues &values)
		: rate(spec.sampleRate), maximumCutoff(static_cast<float>(rate * 0.45))
	{
		configure(filterSettings(values)); dsp.prepare(spec);
	}
	void process(juce::AudioBuffer<float> &audio, const ParameterValues &values) override
	{
		const auto settings = filterSettings(values);
		if (settings != previous) configure(settings);
		juce::dsp::AudioBlock<float> block(audio); dsp.process(juce::dsp::ProcessContextReplacing<float>(block));
	}
	void reset() override { dsp.reset(); }
private:
	using Settings = std::array<float, 3>;
	Settings filterSettings(const ParameterValues &values) const
	{
		return {values[0], std::min(values[1], maximumCutoff), values[2]};
	}
	void configure(const Settings &settings)
	{
		const auto [modeValue, cutoff, q] = settings;
		using Coefficients = juce::dsp::IIR::ArrayCoefficients<float>;
		const auto mode = static_cast<int>(std::round(modeValue));
		const auto coefficients = mode == 0 ? Coefficients::makeLowPass(rate, cutoff, q)
			: mode == 1 ? Coefficients::makeHighPass(rate, cutoff, q) : Coefficients::makeBandPass(rate, cutoff, q);
		*dsp.state = coefficients; previous = settings;
	}
	double rate;
	float maximumCutoff;
	Settings previous{};
	juce::dsp::ProcessorDuplicator<juce::dsp::IIR::Filter<float>, juce::dsp::IIR::Coefficients<float>> dsp;
};

class FirFilter final : public StandardProcessor {
public:
	FirFilter(const juce::dsp::ProcessSpec &spec, const ParameterValues &values) : rate(spec.sampleRate)
	{
		std::array<float, 65> taps{}; taps[32] = 1;
		dsp.state = new juce::dsp::FIR::Coefficients<float>(taps.data(), taps.size());
		configure(values[0]); dsp.prepare(spec);
	}
	void process(juce::AudioBuffer<float> &audio, const ParameterValues &values) override
	{
		if (values[0] != previousCutoff) configure(values[0]);
		juce::dsp::AudioBlock<float> block(audio); dsp.process(juce::dsp::ProcessContextReplacing<float>(block));
	}
	void reset() override { dsp.reset(); }
private:
	void configure(float value)
	{
		const double maximumCutoff = rate * 0.45;
		if (value >= maximumCutoff && previousCutoff >= maximumCutoff) {
			previousCutoff = value;
			return;
		}
		const double cutoff = std::min(static_cast<double>(value), maximumCutoff) / rate;
		auto *taps = dsp.state->getRawCoefficients();
		// The constructor initializes the shared window before the first block.
		static const auto window = []() {
			std::array<double, 65> coefficients{};
			for (std::size_t i = 0u; i < coefficients.size(); ++i) {
				coefficients[i] = 0.54 - 0.46 * std::cos(2 * juce::MathConstants<double>::pi * static_cast<double>(i) / 64);
			}
			return coefficients;
		}();
		// The sinc is even. Each tap keeps its own Hamming weight.
		taps[32] = static_cast<float>(2 * cutoff * window[32]);
		for (std::size_t i = 0u; i < 32u; ++i) {
			const int offset = static_cast<int>(i) - 32;
			const double sinc = std::sin(2 * juce::MathConstants<double>::pi * cutoff * offset)
				/ (juce::MathConstants<double>::pi * offset);
			taps[i] = static_cast<float>(sinc * window[i]);
			taps[64u - i] = static_cast<float>(sinc * window[64u - i]);
		}
		double sum = 0;
		for (int i = 0; i < 65; ++i) sum += taps[i];
		for (int i = 0; i < 65; ++i) taps[i] /= static_cast<float>(sum);
		previousCutoff = value;
	}
	double rate;
	float previousCutoff = 0;
	juce::dsp::ProcessorDuplicator<juce::dsp::FIR::Filter<float>, juce::dsp::FIR::Coefficients<float>> dsp;
};
}

std::unique_ptr<StandardProcessor> makeFilterProcessor(Kind kind, const juce::dsp::ProcessSpec &spec, const ParameterValues &values)
{
	switch (kind) {
	case Kind::iirFilter: return std::make_unique<IirFilter>(spec, values);
	case Kind::firFilter: return std::make_unique<FirFilter>(spec, values);
	case Kind::stateVariableFilter: return std::make_unique<TptFilter<juce::dsp::StateVariableTPTFilter<float>>>(spec, values);
	case Kind::firstOrderFilter: return std::make_unique<TptFilter<juce::dsp::FirstOrderTPTFilter<float>>>(spec, values);
	case Kind::linkwitzRileyFilter: return std::make_unique<TptFilter<juce::dsp::LinkwitzRileyFilter<float>>>(spec, values);
	default: throw std::invalid_argument("Unsupported JUCE processor kind");
	}
}
}
