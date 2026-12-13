/* SPDX-License-Identifier: AGPL-3.0-only */

#include "processor.h"
#include <juce_audio_formats/juce_audio_formats.h>
#include <algorithm>
#include <bit>
#include <cmath>
#include <cstring>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <cstdlib>
#include <new>
#include <numbers>

thread_local bool processing = false;
thread_local size_t realtimeAllocations = 0;
void *operator new(std::size_t size)
{
	if (processing) ++realtimeAllocations;
	if (auto *memory = std::malloc(size == 0 ? 1 : size)) return memory;
	throw std::bad_alloc();
}
void *operator new[](std::size_t size) { return ::operator new(size); }
void operator delete(void *memory) noexcept { std::free(memory); }
void operator delete[](void *memory) noexcept { std::free(memory); }
void operator delete(void *memory, std::size_t) noexcept { std::free(memory); }
void operator delete[](void *memory, std::size_t) noexcept { std::free(memory); }

using namespace soundscaper::effects;

void checkConvolutionReplacement();

void require(bool value, const char *message)
{
	if (!value) throw std::runtime_error(message);
}

double filterGain(Processor &processor, double frequency)
{
	require(processor.reset(), "reset filter before measuring response");
	juce::AudioBuffer<float> audio(2, 256);
	double inputEnergy = 0.0, outputEnergy = 0.0;
	for (int block = 0; block < 40; ++block) {
		for (int frame = 0; frame < audio.getNumSamples(); ++frame) {
			const int position = block * audio.getNumSamples() + frame;
			const float sample = static_cast<float>(std::sin(2.0 * std::numbers::pi * frequency * position / 48000.0) * 0.25);
			audio.setSample(0, frame, sample);
			audio.setSample(1, frame, -sample);
			if (block >= 16) inputEnergy += static_cast<double>(sample) * sample;
		}
		require(processor.process(audio), "process filter response");
		if (block < 16) continue;
		for (int frame = 0; frame < audio.getNumSamples(); ++frame) {
			const float sample = audio.getSample(0, frame);
			require(std::isfinite(sample) && sample == -audio.getSample(1, frame), "stereo filter response");
			outputEnergy += static_cast<double>(sample) * sample;
		}
	}
	return std::sqrt(outputEnergy / inputEnergy);
}

void checkFilterModeRouting()
{
	Processor filter(Kind::stateVariableFilter);
	require(filter.prepare(48000, 256), "prepare state variable filter");
	require(filterGain(filter, 125) > 0.98 && filterGain(filter, 8000) < 0.05, "state variable low-pass filters high frequencies");
	for (const auto kind : { Kind::firstOrderFilter, Kind::linkwitzRileyFilter, Kind::iirFilter }) {
		Processor other(kind);
		require(other.setParameter(0, 0.5) && other.prepare(48000, 256), "prepare neighboring high-pass filter");
		require(filterGain(other, 125) < 0.15 && filterGain(other, 8000) > 0.97, "neighboring high-pass response");
		if (kind == Kind::iirFilter) {
			require(other.setParameter(0, 1.0), "retune the live IIR filter to band-pass");
			require(filterGain(other, 1000) > 0.95 && filterGain(other, 8000) < 0.20, "retuned IIR band-pass response");
		}
	}
	require(filter.setParameter(0, 0.5), "select state variable high-pass");
	require(filterGain(filter, 125) < 0.025 && filterGain(filter, 8000) > 0.99, "state variable high-pass filters low frequencies");
	const auto highPass = filter.saveState();
	require(filter.setParameter(0, 1.0), "select state variable band-pass");
	require(filterGain(filter, 1000) > 0.65 && filterGain(filter, 8000) < 0.15, "state variable band-pass filters high frequencies");
	require(filter.loadState(highPass.getData(), highPass.getSize()) && filter.parameter(0) == 0.5,
		"state variable high-pass retains its persisted mode number");
	require(filterGain(filter, 8000) > 0.99, "restored state variable high-pass response");
}

void checkTptAutomation()
{
	using Filter = juce::dsp::StateVariableTPTFilter<float>;
	constexpr std::array modes{ Filter::Type::lowpass, Filter::Type::highpass, Filter::Type::bandpass };
	struct Settings { size_t mode; double cutoff, resonance, gain; };
	constexpr std::array settings{
		Settings{0, 0.25, 0.25, 0.75}, Settings{0, 0.25, 0.25, 0.50},
		Settings{1, 0.25, 0.25, 0.50}, Settings{1, 0.75, 0.25, 0.50},
		Settings{1, 0.75, 0.65, 0.50}, Settings{1, 0.75, 0.65, 0.50},
		Settings{2, 0.75, 0.65, 0.50}, Settings{2, 0.75, 0.65, 0.50},
	};
	Processor filter(Kind::stateVariableFilter);
	const juce::dsp::ProcessSpec spec{48000, 64, 2};
	require(filter.prepare(spec.sampleRate, spec.maximumBlockSize), "prepare TPT automation fixture");
	const auto &parameters = effectSpec(filter.kind).parameters;
	Filter reference;
	reference.prepare(spec);
	juce::dsp::Gain<float> gain;
	gain.setGainDecibels(parameters[3].physical(static_cast<float>(filter.parameter(3))));
	gain.prepare(spec);
	gain.setRampDurationSeconds(0.01);
	for (size_t block = 0; block < settings.size(); ++block) {
		const auto &step = settings[block];
		require(filter.setParameter(0, static_cast<double>(step.mode) / 2.0) && filter.setParameter(1, step.cutoff)
			&& filter.setParameter(2, step.resonance) && filter.setParameter(3, step.gain), "automate TPT settings");
		if (block == 6) {
			const auto state = filter.saveState();
			require(filter.loadState(state.getData(), state.getSize()), "reopen automated TPT state");
		}
		if (block == 5 || block == 6) {
			require(filter.reset(), "reset automated TPT filter");
			reference.reset();
			gain.reset();
		}
		const int frames = 7 + static_cast<int>(block) * 5;
		juce::AudioBuffer<float> actual(2, frames), expected(2, frames);
		for (int channel = 0; channel < 2; ++channel) {
			for (int frame = 0; frame < frames; ++frame) {
				const float sample = static_cast<float>((7 * frame + 5 * channel) % 31 - 15) / 32.0F;
				actual.setSample(channel, frame, sample);
				expected.setSample(channel, frame, sample);
			}
		}
		reference.setType(modes[step.mode]);
		reference.setCutoffFrequency(parameters[1].physical(static_cast<float>(step.cutoff)));
		reference.setResonance(parameters[2].physical(static_cast<float>(step.resonance)));
		gain.setGainDecibels(parameters[3].physical(static_cast<float>(step.gain)));
		juce::dsp::AudioBlock<float> expectedBlock(expected);
		juce::dsp::ProcessContextReplacing<float> context(expectedBlock);
		const juce::ScopedNoDenormals noDenormals;
		reference.process(context);
		gain.process(context);
		require(filter.process(actual), "process automated TPT filter");
		for (int channel = 0; channel < 2; ++channel) {
			require(std::memcmp(actual.getReadPointer(channel), expected.getReadPointer(channel), static_cast<size_t>(frames) * sizeof(float)) == 0,
				"TPT automation, reset and reopen match a fresh coefficient update on every block");
		}
	}
}

void checkFirAutomation(double sampleRate)
{
	const juce::dsp::ProcessSpec spec{sampleRate, 128, 2};
	Processor filter(Kind::firFilter);
	require(filter.prepare(spec.sampleRate, spec.maximumBlockSize) && filter.latencyFrames() == 32, "prepare FIR");
	const auto &parameters = effectSpec(filter.kind).parameters;
	juce::dsp::ProcessorDuplicator<juce::dsp::FIR::Filter<float>, juce::dsp::FIR::Coefficients<float>> reference;
	std::array<float, 65> taps{};
	reference.state = new juce::dsp::FIR::Coefficients<float>(taps.data(), taps.size());
	reference.prepare(spec);
	juce::dsp::Gain<float> gain;
	gain.setGainDecibels(parameters[1].physical(static_cast<float>(filter.parameter(1))));
	gain.prepare(spec);
	gain.setRampDurationSeconds(0.01);
	struct Block { int frames; double cutoff, gain; };
	constexpr std::array blocks{
		Block{17, 0.25, 0.75}, Block{32, 0.25, 0.50}, Block{128, 1.0, 0.50},
		Block{31, 0.60, 0.60}, Block{64, 0.60, 0.60}, Block{89, 0.30, 0.40}, Block{42, 0.30, 0.40},
	};
	for (size_t block = 0u; block < blocks.size(); ++block) {
		const auto &step = blocks[block];
		require(filter.setParameter(0, step.cutoff) && filter.setParameter(1, step.gain), "automate FIR settings");
		const float gainDb = parameters[1].physical(static_cast<float>(step.gain));
		if (block == 5u) {
			const auto state = filter.saveState();
			require(filter.loadState(state.getData(), state.getSize()), "reopen automated FIR state");
			gain.setGainDecibels(gainDb);
		}
		if (block == 3u || block == 5u) {
			require(filter.reset(), "reset automated FIR filter");
			reference.reset();
			gain.reset();
		}
		const double hz = parameters[0].physical(static_cast<float>(step.cutoff));
		const double cutoff = std::min(hz, spec.sampleRate * 0.45) / spec.sampleRate;
		double sum = 0.0;
		for (int index = 0; index < static_cast<int>(taps.size()); ++index) {
			const int offset = index - 32;
			const double angle = std::numbers::pi * offset;
			const double sinc = offset == 0 ? 2 * cutoff : std::sin(2 * std::numbers::pi * cutoff * offset) / angle;
			const double window = 0.54 - 0.46 * std::cos(2 * std::numbers::pi * index / 64);
			taps[index] = static_cast<float>(sinc * window);
			sum += taps[index];
		}
		for (auto &tap : taps) tap /= static_cast<float>(sum);
		std::copy(taps.begin(), taps.end(), reference.state->getRawCoefficients());

		juce::AudioBuffer<float> actual(2, step.frames);
		for (int channel = 0; channel < 2; ++channel) {
			for (int frame = 0; frame < step.frames; ++frame) {
				const float sample = static_cast<float>((7 * frame + 5 * channel) % 31 - 15) / 32.0F;
				actual.setSample(channel, frame, frame == channel ? -0.0F : sample);
			}
		}
		juce::AudioBuffer<float> expected(actual);
		gain.setGainDecibels(gainDb);
		juce::dsp::AudioBlock<float> expectedBlock(expected);
		juce::dsp::ProcessContextReplacing<float> context(expectedBlock);
		const juce::ScopedNoDenormals noDenormals;
		reference.process(context);
		gain.process(context);
		processing = true;
		const bool rendered = filter.process(actual);
		processing = false;
		require(rendered, "process automated FIR");
		for (int channel = 0; channel < 2; ++channel) {
			require(std::memcmp(actual.getReadPointer(channel), expected.getReadPointer(channel),
				static_cast<size_t>(step.frames) * sizeof(float)) == 0, "FIR automation matches newly calculated window");
		}
	}
}

void checkDryWaveshaper()
{
	Processor shape(Kind::waveshaper);
	constexpr float infinity = std::numeric_limits<float>::infinity();
	constexpr std::array samples{-0.0F, 0.0F, -0.5F, 0.375F, -infinity, infinity,
		std::numeric_limits<float>::quiet_NaN()};
	const int frames = static_cast<int>(samples.size());
	require(shape.setParameter(1, 0.0) && shape.prepare(48000, 32), "prepare dry Waveshaper");
	juce::AudioBuffer<float> audio(2, frames);
	for (int channel = 0; channel < 2; ++channel) audio.copyFrom(channel, 0, samples.data(), frames);
	require(shape.process(audio), "process dry Waveshaper");
	for (int channel = 0; channel < 2; ++channel) {
		require(std::memcmp(audio.getReadPointer(channel), samples.data(), (samples.size() - 1) * sizeof(float)) == 0,
			"dry Waveshaper preserves exact PCM, signed zero and infinities");
		require(std::isnan(audio.getSample(channel, frames - 1)), "dry Waveshaper preserves NaN");
	}
}

void checkReverbWetMix()
{
	constexpr int blockSize = 256;
	constexpr std::array drySamples{0.375F, -0.5F};
	Processor reverb(Kind::reverb);
	Processor convolution(Kind::convolution);
	juce::AudioBuffer<float> ir(1, 1);
	ir.setSample(0, 0, 0.5F);
	require(reverb.setParameter(2, 0) && reverb.prepare(48000, blockSize), "prepare dry reverb");
	require(convolution.setImpulse(ir, 48000, "Dry mix control") && convolution.setParameter(0, 0)
		&& convolution.prepare(48000, blockSize), "prepare dry convolution control");
	juce::AudioBuffer<float> dry(2, blockSize);
	const auto fillDryInput = [&]() {
		for (int channel = 0; channel < 2; ++channel)
			std::fill_n(dry.getWritePointer(channel), blockSize, drySamples[channel]);
	};
	for (auto *effect : { &convolution, &reverb }) {
		fillDryInput();
		require(effect->process(dry), "process dry stereo mix");
		for (int channel = 0; channel < 2; ++channel) {
			for (int frame = 0; frame < blockSize; ++frame) {
				require(std::bit_cast<uint32_t>(dry.getSample(channel, frame)) == std::bit_cast<uint32_t>(drySamples[channel]),
					"zero percent wet is byte-exact dry PCM from the first frame");
			}
		}
	}
	require(reverb.setParameter(2, 1), "automate reverb wet mix");
	juce::SmoothedValue<float> dryGain(1.0F);
	dryGain.reset(48000, 0.01);
	dryGain.setTargetValue(0.0F);
	for (int block = 0; block < 2; ++block) {
		fillDryInput();
		require(reverb.process(dry), "process the live wet mix ramp");
		for (int frame = 0; frame < blockSize; ++frame) {
			const float gain = dryGain.getNextValue();
			for (int channel = 0; channel < 2; ++channel) {
				const float expected = gain == 0.0F ? 0.0F : drySamples[channel] * gain;
				require(std::bit_cast<uint32_t>(dry.getSample(channel, frame)) == std::bit_cast<uint32_t>(expected),
					"live wet mix follows the dry gain ramp before the first reflection");
			}
		}
	}

	Processor fullyWet(Kind::reverb), halfWet(Kind::reverb);
	require(fullyWet.setParameter(2, 1) && fullyWet.prepare(48000, blockSize), "prepare fully wet reverb");
	require(halfWet.setParameter(2, 0.5), "set reverb midpoint");
	const auto midpoint = halfWet.saveState();
	require(halfWet.setParameter(2, 0) && halfWet.prepare(48000, blockSize)
		&& halfWet.loadState(midpoint.getData(), midpoint.getSize()) && halfWet.parameter(2) == 0.5,
		"restore the saved reverb midpoint");
	juce::AudioBuffer<float> full(2, blockSize), half(2, blockSize);
	float tailPeak = 0.0F;
	for (int block = 0; block < 24; ++block) {
		full.clear(); half.clear();
		if (block == 0) {
			for (int channel = 0; channel < 2; ++channel) {
				full.setSample(channel, 0, drySamples[channel]);
				half.setSample(channel, 0, drySamples[channel]);
			}
		}
		require(fullyWet.process(full) && halfWet.process(half), "process wet reverb mixes");
		for (int channel = 0; channel < 2; ++channel) {
			for (int frame = 0; frame < blockSize; ++frame) {
				const float wet = full.getSample(channel, frame);
				if (block == 0 && frame == 0) require(wet == 0.0F, "fully wet reverb has no direct impulse");
				const float direct = block == 0 && frame == 0 ? drySamples[channel] : 0.0F;
				require(half.getSample(channel, frame) == (wet + direct) * 0.5F, "reverb midpoint combines half dry and half wet");
				tailPeak = std::max(tailPeak, std::abs(wet));
			}
		}
	}
	require(tailPeak > 0.001F, "reverb produces a wet tail");
}

void checkImpulseStateEncoding()
{
	const float subnormal = std::numeric_limits<float>::denorm_min();
	const std::array left{-0.0F, subnormal, 0.5F};
	const std::array right{0.25F, -subnormal, -0.75F};
	juce::AudioBuffer<float> ir(2, 3);
	ir.copyFrom(0, 0, left.data(), 3);
	ir.copyFrom(1, 0, right.data(), 3);
	Processor convolution(Kind::convolution);
	require(convolution.setParameter(0, 0.25) && convolution.setParameter(1, 0.5) && convolution.setParameter(2, 0.75)
		&& convolution.setImpulse(ir, 48000, juce::String::fromUTF8("Hall \xc3\xa9")), "prepare state serialization fixture");
	constexpr std::array<uint8_t, 71> golden{
		0x31, 0x45, 0x4a, 0x53, 0x02, 0x00, 0x00, 0x00, // State magic and convolution kind.
		0x00, 0x00, 0x80, 0x3e, 0x00, 0x00, 0x00, 0x3f, 0x00, 0x00, 0x40, 0x3f, // Normalized parameters.
		0x00, 0x00, 0x00, 0x00, 0x00, 0x70, 0xe7, 0x40, // 48 kHz.
		0x02, 0x00, 0x00, 0x00, 0x03, 0x00, 0x00, 0x00, 0x07, 0x00, 0x00, 0x00, // Channels, frames, name bytes.
		'H', 'a', 'l', 'l', ' ', 0xc3, 0xa9,
		0x00, 0x00, 0x00, 0x80, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x3f, // Left samples.
		0x00, 0x00, 0x80, 0x3e, 0x01, 0x00, 0x00, 0x80, 0x00, 0x00, 0x40, 0xbf, // Right samples.
	};
	const auto state = convolution.saveState();
	require(state.getSize() == golden.size() && std::memcmp(state.getData(), golden.data(), golden.size()) == 0,
		"exact little-endian stereo impulse state bytes");
	Processor restored(Kind::convolution);
	constexpr int blockSize = 128;
	require(restored.prepare(48000, blockSize) && restored.loadState(golden.data(), golden.size()) && restored.saveState() == state,
		"golden impulse state reopens in a prepared processor and saves unchanged");
	require(!restored.loadState(golden.data(), golden.size() - 1) && restored.saveState() == state,
		"truncated impulse state preserves the previously loaded state");
	auto invalid = golden;
	constexpr size_t channelCountOffset = 28;
	invalid[channelCountOffset] = 0;
	require(!restored.loadState(invalid.data(), invalid.size()) && restored.saveState() == state,
		"zero-channel geometry preserves the previously loaded state");
	invalid = golden;
	constexpr std::array<uint8_t, 4> nonfinite{ 0x00, 0x00, 0x80, 0x7f };
	std::copy(nonfinite.begin(), nonfinite.end(), invalid.end() - nonfinite.size());
	require(!restored.loadState(invalid.data(), invalid.size()) && restored.saveState() == state,
		"a nonfinite sample in the last plane preserves the previously loaded state");
	constexpr int preDelayFrames = 24000;
	const float gain = juce::Decibels::decibelsToGain(-6.0F);
	juce::AudioBuffer<float> audio(2, blockSize);
	for (int offset = 0; offset <= preDelayFrames; offset += blockSize) {
		audio.clear();
		if (offset == 0) {
			audio.setSample(0, 0, 1.0F);
			audio.setSample(1, 0, 1.0F);
		}
		require(restored.process(audio), "render previously restored state after rejected replacements");
		for (int channel = 0; channel < 2; ++channel) {
			const auto &impulse = channel == 0 ? left : right;
			for (int frame = 0; frame < blockSize; ++frame) {
				const int tap = offset + frame - preDelayFrames;
				float expected = offset + frame == 0 ? 0.75F : 0.0F;
				if (tap >= 0 && tap < 3) expected += impulse[tap] * 0.25F;
				require(std::abs(audio.getSample(channel, frame) - expected * gain) < 1e-6F,
					"active convolution uses the exact restored stereo impulse and pre-delay");
			}
		}
	}
}

void checkStereoDelay()
{
	constexpr int blockSize = 256;
	constexpr float feedback = 0.475F;
	constexpr std::array input{ -0.5F, 0.25F };
	Processor delay(Kind::delay);
	require(delay.setParameter(0, 0) && delay.setParameter(1, 0.5) && delay.setParameter(2, 1)
		&& delay.prepare(48000, blockSize), "prepare wet stereo Delay");
	juce::AudioBuffer<float> mono(1, blockSize);
	mono.clear();
	require(!delay.process(mono), "bundled stereo Delay refuses mono audio");
	juce::AudioBuffer<float> audio(2, blockSize);
	const auto checkTaps = [&](Processor &effect, int delayFrames) {
		audio.clear();
		audio.setSample(0, 0, input[0]);
		audio.setSample(1, 1, input[1]);
		require(effect.process(audio), "process wet stereo Delay impulse");
		for (int channel = 0; channel < 2; ++channel) {
			float tap = input[channel];
			for (int frame = 0; frame < blockSize; ++frame) {
				float expected = 0.0F;
				if (frame > channel && (frame - channel) % delayFrames == 0) {
					expected = tap;
					tap *= feedback;
				}
				require(audio.getSample(channel, frame) == expected, "Delay preserves independent stereo arrivals and feedback");
			}
		}
	};
	checkTaps(delay, 48);
	const auto &time = effectSpec(Kind::delay).parameters[0];
	require(delay.setParameter(0, time.normalized(2.0F)), "automate Delay to two milliseconds");
	for (int block = 0; block < 2; ++block) {
		audio.clear();
		require(delay.process(audio), "let Delay automation settle");
	}
	require(delay.reset(), "reset Delay after automation");
	checkTaps(delay, 96);
	const auto preset = delay.saveState();
	Processor reopened(Kind::delay);
	require(reopened.prepare(48000, blockSize) && reopened.loadState(preset.getData(), preset.getSize())
		&& reopened.saveState() == preset, "reopen the exact Delay preset");
	checkTaps(reopened, 96);
}

void checkConvolutionPreDelay()
{
	constexpr int blockSize = 128;
	juce::AudioBuffer<float> ir(2, 1);
	ir.setSample(0, 0, 0.5F);
	ir.setSample(1, 0, -0.5F);
	juce::AudioBuffer<float> mono(1, blockSize), oversized(2, blockSize + 1), audio(2, blockSize);
	mono.clear();
	oversized.clear();
	for (const float delayFrames : { 0.0F, 0.5F, 2.0F }) {
		Processor convolution(Kind::convolution);
		require(convolution.setImpulse(ir, 48000, "Stereo taps") && convolution.setParameter(0, 1)
			&& convolution.setParameter(1, static_cast<double>(delayFrames) / 48000.0)
			&& convolution.prepare(48000, blockSize), "prepare Convolution Reverb pre-delay");
		require(!convolution.process(mono) && !convolution.process(oversized), "Convolution Reverb refuses invalid PCM geometry");
		audio.clear();
		audio.setSample(0, 0, -0.5F);
		audio.setSample(1, 1, 0.25F);
		require(convolution.process(audio), "process wet stereo Convolution Reverb impulse");
		const int wholeFrames = static_cast<int>(delayFrames);
		const float fraction = delayFrames - static_cast<float>(wholeFrames);
		for (int channel = 0; channel < 2; ++channel) {
			const float pulse = channel == 0 ? -0.25F : -0.125F;
			for (int frame = 0; frame < blockSize; ++frame) {
				float expected = 0.0F;
				if (frame == channel + wholeFrames) expected = pulse * (1.0F - fraction);
				if (frame == channel + wholeFrames + 1) expected = pulse * fraction;
				require(std::abs(audio.getSample(channel, frame) - expected) < 1e-6F,
					"Convolution Reverb preserves zero, fractional and independent stereo tap timing");
			}
		}
	}
}

int main()
{
	try {
		Processor gain(Kind::gain);
		require(gain.setParameter(0, 0.5), "gain parameter"); // -24 dB
		require(gain.prepare(48000, 256), "prepare gain");
		juce::AudioBuffer<float> audio(2, 256);
		for (int channel = 0; channel < 2; ++channel)
			for (int frame = 0; frame < 256; ++frame) audio.setSample(channel, frame, 1.0f);
		require(gain.process(audio), "process gain");
		require(std::abs(audio.getSample(0, 0) - std::pow(10.0f, -24.0f / 20.0f)) < 1e-6f, "gain amplitude");
		require(!gain.setParameter(0, NAN) && !gain.setParameter(0, 1.01), "invalid parameter");
		checkFilterModeRouting();
		checkTptAutomation();
		for (const double rate : { 8000.0, 32000.0, 48000.0, 192000.0 }) checkFirAutomation(rate);
		checkDryWaveshaper();
		checkReverbWetMix();
		checkImpulseStateEncoding();
		checkStereoDelay();
		checkConvolutionPreDelay();
		checkConvolutionReplacement();

		Processor reverb(Kind::convolution);
		require(reverb.setParameter(0, 1.0), "wet mix");
		juce::AudioBuffer<float> ir(2, 600);
		ir.clear();
		ir.setSample(0, 0, 0.5f); ir.setSample(0, 300, 0.25f);
		ir.setSample(1, 0, -0.5f); ir.setSample(1, 511, 0.125f);
		require(reverb.setImpulse(ir, 48000, "Test room"), "load impulse");
		require(reverb.prepare(48000, 256), "prepare convolution");
		const auto state = reverb.saveState();
		Processor restored(Kind::convolution);
		require(restored.prepare(48000, 256), "prepare restored");
		require(restored.loadState(state.getData(), state.getSize()), "restore embedded IR after activation");
		for (int block = 0; block < 3; ++block) {
			audio.setSize(2, block == 2 ? 88 : 256, false, false, true);
			audio.clear();
			if (block == 0) { audio.setSample(0, 0, 1); audio.setSample(1, 0, 1); }
			require(restored.process(audio), "restored convolution");
			for (int frame = 0; frame < audio.getNumSamples(); ++frame) {
				const int absolute = block * 256 + frame;
				const float left = absolute == 0 ? 0.5f : absolute == 300 ? 0.25f : 0;
				const float right = absolute == 0 ? -0.5f : absolute == 511 ? 0.125f : 0;
				require(std::abs(audio.getSample(0, frame) - left) < 1e-5f, "left IR and tail");
				require(std::abs(audio.getSample(1, frame) - right) < 1e-5f, "right IR and tail");
			}
		}
		require(!gain.loadState(state.getData(), state.getSize()), "cross-effect state rejected");
		require(!restored.loadState(state.getData(), state.getSize() - 1), "truncated state rejected");
		require(restored.saveState() == state, "failed restore preserves state");
		require(restored.reset(), "seek/reset");
		audio.clear(); audio.setSample(0, 0, 1);
		require(restored.process(audio) && std::abs(audio.getSample(0, 0) - 0.5f) < 1e-5f, "reset retains IR");
		juce::AudioBuffer<float> mono(1, 1); mono.setSample(0, 0, 1);
		Processor delayed(Kind::convolution);
		require(delayed.setParameter(0, 1) && delayed.setParameter(1, 2.0 / 48000), "pre-delay controls");
		require(delayed.setImpulse(mono, 48000, "Mono") && delayed.prepare(48000, 256), "mono IR");
		audio.clear(); audio.setSample(0, 0, 1); audio.setSample(1, 0, 1);
		processing = true;
		const bool delayedResult = delayed.process(audio);
		processing = false;
		require(delayedResult && std::abs(audio.getSample(0, 2) - 1) < 1e-5f
			&& std::abs(audio.getSample(1, 2) - 1) < 1e-5f && std::abs(audio.getSample(0, 0)) < 1e-5f, "stereo mono-IR and pre-delay");
		require(restored.setImpulse(mono, 48000, "Replacement"), "prepare IR replacement");
		for (int block = 0; block < 30; ++block) {
			for (int channel = 0; channel < 2; ++channel)
				for (int frame = 0; frame < audio.getNumSamples(); ++frame) audio.setSample(channel, frame, 1);
			processing = true;
			const bool result = restored.process(audio);
			processing = false;
			require(result, "IR crossfade");
		}
		require(std::abs(audio.getSample(0, 0) - 1) < 1e-5f, "IR crossfade completes");
		require(realtimeAllocations == 0, "audio processing allocated C++ objects");
		const auto file = juce::File::createTempFile(".wav");
		juce::WavAudioFormat wav;
		std::unique_ptr<juce::OutputStream> stream = std::make_unique<juce::FileOutputStream>(file);
		auto writer = wav.createWriterFor(stream, juce::AudioFormatWriterOptions()
			.withSampleRate(48000).withNumChannels(1).withBitsPerSample(16));
		mono.setSample(0, 0, 0.5f);
		require(writer && writer->writeFromAudioSampleBuffer(mono, 0, 1), "write independent WAV fixture");
		writer.reset();
		Processor fileReverb(Kind::convolution); juce::String error;
		require(fileReverb.setParameter(0, 1) && fileReverb.loadImpulseFile(file, error), "load WAV impulse");
		require(file.deleteFile(), "remove original IR file");
		const auto embedded = fileReverb.saveState();
		Processor reopened(Kind::convolution);
		require(reopened.prepare(96000, 256) && reopened.loadState(embedded.getData(), embedded.getSize()), "restore WAV IR at another context rate");
		audio.clear(); audio.setSample(0, 0, 1);
		require(reopened.process(audio) && audio.getMagnitude(0, audio.getNumSamples()) > 0.1f,
			"embedded IR survives deletion and sample-rate conversion");
		std::cout << "JUCE gain, embedded stereo IR, tail, restore and reset passed\n";
		return 0;
	} catch (const std::exception &error) {
		std::cerr << error.what() << '\n';
		return 1;
	}
}
