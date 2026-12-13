/* SPDX-License-Identifier: AGPL-3.0-only */
#include "standard_processors.h"
#include <functional>
#include <type_traits>

namespace soundscaper::effects {
namespace {
void setPannerRule(juce::dsp::Panner<float> &dsp, float value)
{
	dsp.setRule(static_cast<juce::dsp::PannerRule>(static_cast<int>(std::round(value))));
}

template <typename Dsp> class JuceProcessor final : public StandardProcessor {
public:
	using Configure = std::function<void(Dsp &, const ParameterValues &)>;
	JuceProcessor(const juce::dsp::ProcessSpec &spec, const ParameterValues &values, Configure configure)
		: apply(std::move(configure)), previous(values)
	{
		if constexpr (std::is_same_v<Dsp, juce::dsp::Reverb>) {
			// Preparation resets the reverb's gain ramps to their target values.
			apply(dsp, values);
			dsp.prepare(spec);
		} else {
			dsp.prepare(spec);
			apply(dsp, values);
		}
		dsp.reset();
	}
	void process(juce::AudioBuffer<float> &audio, const ParameterValues &values) override
	{
		if (values != previous) {
			if constexpr (std::is_same_v<Dsp, juce::dsp::Panner<float>>) {
				// Either setter recalculates both channel gains.
				if (values[1] != previous[1]) setPannerRule(dsp, values[1]);
				if (values[0] != previous[0]) dsp.setPan(values[0]);
			} else if constexpr (std::is_same_v<Dsp, juce::dsp::Compressor<float>>
				|| std::is_same_v<Dsp, juce::dsp::NoiseGate<float>>) {
				// Each setter recalculates the envelope coefficients.
				if (values[0] != previous[0]) dsp.setThreshold(values[0]);
				if (values[1] != previous[1]) dsp.setRatio(values[1]);
				if (values[2] != previous[2]) dsp.setAttack(values[2]);
				if (values[3] != previous[3]) dsp.setRelease(values[3]);
			} else if constexpr (std::is_same_v<Dsp, juce::dsp::Limiter<float>>) {
				if (values[0] != previous[0]) dsp.setThreshold(values[0]);
				if (values[1] != previous[1]) dsp.setRelease(values[1]);
			} else {
				apply(dsp, values);
			}
			previous = values;
		}
		juce::dsp::AudioBlock<float> block(audio);
		dsp.process(juce::dsp::ProcessContextReplacing<float>(block));
	}
	void reset() override { dsp.reset(); }
private:
	Dsp dsp;
	Configure apply;
	ParameterValues previous;
};

class Bias final : public StandardProcessor {
public:
	Bias(const juce::dsp::ProcessSpec &spec, const ParameterValues &values)
		: rampFrames(static_cast<int>(std::floor(spec.sampleRate * rampSeconds)))
	{
		dsp.prepare(spec);
		dsp.setBias(values[0]);
		dsp.setRampDurationSeconds(rampSeconds);
		dsp.reset();
	}
	void process(juce::AudioBuffer<float> &audio, const ParameterValues &values) override
	{
		const float previous = dsp.getBias();
		if (values[0] != previous) {
			dsp.setBias(values[0]);
			// Use JUCE's own comparison to tell whether a new ramp started.
			if (dsp.getBias() != previous) remainingFrames = rampFrames;
		}
		const int frames = audio.getNumSamples();
		if (remainingFrames == 0) {
			for (int channel = 0; channel < audio.getNumChannels(); ++channel) {
				juce::FloatVectorOperations::add(audio.getWritePointer(channel), dsp.getBias(), frames);
			}
			return;
		}
		juce::dsp::AudioBlock<float> block(audio);
		dsp.process(juce::dsp::ProcessContextReplacing<float>(block));
		remainingFrames = std::max(0, remainingFrames - frames);
	}
	void reset() override
	{
		dsp.reset();
		remainingFrames = 0;
	}
private:
	static constexpr double rampSeconds = 0.01;
	const int rampFrames;
	int remainingFrames = 0;
	juce::dsp::Bias<float> dsp;
};

class Delay final : public StandardProcessor {
public:
	Delay(const juce::dsp::ProcessSpec &spec, const ParameterValues &values) : rate(static_cast<float>(spec.sampleRate))
	{
		line.setMaximumDelayInSamples(static_cast<int>(std::ceil(spec.sampleRate * 2)) + 1);
		line.prepare(spec);
		time.reset(spec.sampleRate, 0.01); time.setCurrentAndTargetValue(values[0] * rate / 1000);
		feedback.reset(spec.sampleRate, 0.01); feedback.setCurrentAndTargetValue(values[1] / 100);
		mix.reset(spec.sampleRate, 0.01); mix.setCurrentAndTargetValue(values[2] / 100);
	}
	void process(juce::AudioBuffer<float> &audio, const ParameterValues &values) override
	{
		time.setTargetValue(values[0] * rate / 1000);
		feedback.setTargetValue(values[1] / 100); mix.setTargetValue(values[2] / 100);
		if (time.isSmoothing()) processBlock<true>(audio);
		else {
			line.setDelay(time.getTargetValue());
			processBlock<false>(audio);
		}
	}
	void reset() override
	{
		line.reset(); time.setCurrentAndTargetValue(time.getTargetValue());
		feedback.setCurrentAndTargetValue(feedback.getTargetValue()); mix.setCurrentAndTargetValue(mix.getTargetValue());
	}
private:
	template <bool movingTap>
	void processBlock(juce::AudioBuffer<float> &audio)
	{
		for (int frame = 0; frame < audio.getNumSamples(); ++frame) {
			[[maybe_unused]] const float samples = movingTap ? time.getNextValue() : 0.0f;
			const float gain = feedback.getNextValue(), wet = mix.getNextValue();
			if constexpr (movingTap) line.setDelay(samples);
			for (int channel = 0; channel < audio.getNumChannels(); ++channel) {
				const float input = audio.getSample(channel, frame);
				const float delayed = line.popSample(channel);
				line.pushSample(channel, input + delayed * gain);
				audio.setSample(channel, frame, input * (1 - wet) + delayed * wet);
			}
		}
	}

	float rate;
	juce::dsp::DelayLine<float> line;
	juce::SmoothedValue<float> time, feedback, mix;
};

class Waveshaper final : public StandardProcessor {
public:
	Waveshaper(const juce::dsp::ProcessSpec &spec, const ParameterValues &values)
	{
		drive.reset(spec.sampleRate, 0.01); drive.setCurrentAndTargetValue(juce::Decibels::decibelsToGain(values[0]));
		mix.reset(spec.sampleRate, 0.01); mix.setCurrentAndTargetValue(values[1] / 100);
	}
	void process(juce::AudioBuffer<float> &audio, const ParameterValues &values) override
	{
		drive.setTargetValue(juce::Decibels::decibelsToGain(values[0])); mix.setTargetValue(values[1] / 100);
		const float currentMix = mix.getCurrentValue();
		if (currentMix == 0.0F && !mix.isSmoothing()) [[unlikely]] {
			processDry(audio, currentMix);
			return;
		}
		for (int frame = 0; frame < audio.getNumSamples(); ++frame) {
			const float gain = drive.getNextValue(), wet = mix.getNextValue();
			for (int channel = 0; channel < audio.getNumChannels(); ++channel) {
				const float input = audio.getSample(channel, frame);
				audio.setSample(channel, frame, input * (1 - wet) + shape.processSample(input * gain) * wet);
			}
		}
	}
	void reset() override
	{
		drive.setCurrentAndTargetValue(drive.getTargetValue()); mix.setCurrentAndTargetValue(mix.getTargetValue());
	}
private:
	void processDry(juce::AudioBuffer<float> &audio, float wet)
	{
		for (int frame = 0; frame < audio.getNumSamples(); ++frame) {
			// Keep the drive ramp in sync with subsequent wet processing.
			const float gain = drive.getNextValue();
			for (int channel = 0; channel < audio.getNumChannels(); ++channel) {
				const float input = audio.getSample(channel, frame);
				// With zero mix, only the sign of a non-NaN shaped sample matters.
				const float shaped = std::isnan(input) ? shape.processSample(input * gain) : std::copysign(1.0F, input);
				audio.setSample(channel, frame, input * (1 - wet) + shaped * wet);
			}
		}
	}
	static constexpr auto tanhCurve = [](float value) { return std::tanh(value); };
	static constexpr juce::dsp::WaveShaper<float, decltype(tanhCurve)> shape{tanhCurve};
	juce::SmoothedValue<float> drive, mix;
};
}

std::unique_ptr<StandardProcessor> makeStandardProcessor(Kind kind, const juce::dsp::ProcessSpec &spec, const ParameterValues &values)
{
	switch (kind) {
	case Kind::reverb:
		return std::make_unique<JuceProcessor<juce::dsp::Reverb>>(spec, values, [](auto &dsp, const auto &v) {
			juce::Reverb::Parameters p;
			p.roomSize = v[0] / 100; p.damping = v[1] / 100; p.wetLevel = v[2] / 100;
			// JUCE doubles the dry gain internally.
			p.dryLevel = (1 - p.wetLevel) * 0.5f;
			p.width = v[3] / 100; p.freezeMode = v[4]; dsp.setParameters(p);
		});
	case Kind::chorus:
		return std::make_unique<JuceProcessor<juce::dsp::Chorus<float>>>(spec, values, [](auto &dsp, const auto &v) {
			dsp.setRate(v[0]); dsp.setDepth(v[1] / 100); dsp.setCentreDelay(v[2]);
			dsp.setFeedback(v[3] / 100); dsp.setMix(v[4] / 100);
		});
	case Kind::phaser:
		return std::make_unique<JuceProcessor<juce::dsp::Phaser<float>>>(spec, values, [](auto &dsp, const auto &v) {
			dsp.setRate(v[0]); dsp.setDepth(v[1] / 100); dsp.setCentreFrequency(v[2]);
			dsp.setFeedback(v[3] / 100); dsp.setMix(v[4] / 100);
		});
	case Kind::compressor:
		return std::make_unique<JuceProcessor<juce::dsp::Compressor<float>>>(spec, values, [](auto &dsp, const auto &v) {
			dsp.setThreshold(v[0]); dsp.setRatio(v[1]); dsp.setAttack(v[2]); dsp.setRelease(v[3]);
		});
	case Kind::noiseGate:
		return std::make_unique<JuceProcessor<juce::dsp::NoiseGate<float>>>(spec, values, [](auto &dsp, const auto &v) {
			dsp.setThreshold(v[0]); dsp.setRatio(v[1]); dsp.setAttack(v[2]); dsp.setRelease(v[3]);
		});
	case Kind::limiter:
		return std::make_unique<JuceProcessor<juce::dsp::Limiter<float>>>(spec, values, [](auto &dsp, const auto &v) {
			dsp.setThreshold(v[0]); dsp.setRelease(v[1]);
		});
	case Kind::ladderFilter:
		return std::make_unique<JuceProcessor<juce::dsp::LadderFilter<float>>>(spec, values, [rate = spec.sampleRate](auto &dsp, const auto &v) {
			dsp.setMode(static_cast<juce::dsp::LadderFilterMode>(static_cast<int>(std::round(v[0]))));
			dsp.setCutoffFrequencyHz(std::min(v[1], static_cast<float>(rate * 0.45)));
			dsp.setResonance(v[2] / 100); dsp.setDrive(v[3]);
		});
	case Kind::panner:
		return std::make_unique<JuceProcessor<juce::dsp::Panner<float>>>(spec, values, [](auto &dsp, const auto &v) {
			setPannerRule(dsp, v[1]); dsp.setPan(v[0]);
		});
	case Kind::bias: return std::make_unique<Bias>(spec, values);
	case Kind::delay: return std::make_unique<Delay>(spec, values);
	case Kind::waveshaper: return std::make_unique<Waveshaper>(spec, values);
	default: return makeFilterProcessor(kind, spec, values);
	}
}
}
