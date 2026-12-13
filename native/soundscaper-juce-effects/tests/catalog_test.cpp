/* SPDX-License-Identifier: AGPL-3.0-only */
#include "processor.h"
#include <bit>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <new>
#include <stdexcept>

using namespace soundscaper::effects;
thread_local bool rendering = false;
thread_local size_t allocations = 0;
void *operator new(std::size_t size)
{
	if (rendering) ++allocations;
	if (auto *memory = std::malloc(size == 0 ? 1 : size)) return memory;
	throw std::bad_alloc();
}
void *operator new[](std::size_t size) { return ::operator new(size); }
void operator delete(void *memory) noexcept { std::free(memory); }
void operator delete[](void *memory) noexcept { std::free(memory); }
void operator delete(void *memory, std::size_t) noexcept { std::free(memory); }
void operator delete[](void *memory, std::size_t) noexcept { std::free(memory); }
void require(bool ok, const char *message) { if (!ok) throw std::runtime_error(message); }
void physical(Processor &processor, uint32_t index, float value)
{
	require(processor.setParameter(index, effectSpec(processor.kind).parameters[index].normalized(value)), "physical parameter");
}
void render(Processor &processor, juce::AudioBuffer<float> &audio)
{
	rendering = true;
	const bool result = processor.process(audio);
	rendering = false;
	require(result, "render failed");
	for (int channel = 0; channel < audio.getNumChannels(); ++channel)
		for (int frame = 0; frame < audio.getNumSamples(); ++frame)
			require(std::isfinite(audio.getSample(channel, frame)), "non-finite output");
}
void catalogue()
{
	require(effectCatalog.size() == 18, "complete catalogue");
	for (const auto &effect : effectCatalog) {
		std::cout << effect.name << '\n';
		for (const double rate : {8000.0, 48000.0, 96000.0, 192000.0}) {
			Processor processor(effect.kind);
			require(processor.prepare(rate, 256), "prepare catalogue");
			const auto saved = processor.saveState();
			for (uint32_t index = 0; index < effect.parameterCount; ++index) {
				for (double value : {0.0, 0.37, 1.0}) {
					require(processor.setParameter(index, value), "parameter extremes");
					juce::AudioBuffer<float> audio(2, 17);
					for (int block = 0; block < 24; ++block) {
						for (int channel = 0; channel < 2; ++channel)
							for (int frame = 0; frame < 17; ++frame)
								audio.setSample(channel, frame, static_cast<float>(0.1 * std::sin((block * 17 + frame) * 0.1)));
						render(processor, audio);
					}
				}
				require(processor.setParameter(index, effect.parameters[index].normalized(effect.parameters[index].initial)), "restore parameter");
			}
			require(processor.loadState(saved.getData(), saved.getSize()), "restore catalogue state");
			require(processor.saveState() == saved, "state round trip");
			require(processor.reset(), "seek reset");
			juce::AudioBuffer<float> silence(2, 256); silence.clear(); render(processor, silence);
			if (effect.kind != Kind::bias) require(silence.getMagnitude(0, 256) < 1e-5f, "reset leaked previous history");
		}
	}
	require(allocations == 0, "C++ allocation in audio callback");
}
void oracles()
{
	juce::AudioBuffer<float> audio(2, 256);
	Processor delay(Kind::delay);
	physical(delay, 0, 1); physical(delay, 1, 50); physical(delay, 2, 100);
	require(delay.prepare(8000, 256), "prepare delay");
	audio.clear(); audio.setSample(0, 0, 1); render(delay, audio);
	require(std::abs(audio.getSample(0, 8) - 1) < 1e-5f && std::abs(audio.getSample(0, 16) - 0.5f) < 1e-5f
		&& audio.getSample(0, 0) == 0 && audio.getMagnitude(1, 0, 256) == 0, "delay timing, feedback and channel isolation");
	Processor bias(Kind::bias); physical(bias, 0, 0.25f); require(bias.prepare(48000, 256), "prepare bias");
	audio.clear(); render(bias, audio); require(std::abs(audio.getSample(0, 100) - 0.25f) < 1e-5f, "bias amplitude");
	Processor shape(Kind::waveshaper); physical(shape, 0, 0); require(shape.prepare(48000, 256), "prepare waveshaper");
	audio.clear(); audio.setSample(0, 0, 0.5f); render(shape, audio);
	require(std::abs(audio.getSample(0, 0) - std::tanh(0.5f)) < 1e-5f, "tanh transfer function");
	Processor panner(Kind::panner); physical(panner, 0, -1); require(panner.prepare(48000, 256), "prepare panner");
	for (int channel = 0; channel < 2; ++channel) for (int frame = 0; frame < 256; ++frame) audio.setSample(channel, frame, 1);
	render(panner, audio); require(audio.getSample(0, 255) > 0.9f && audio.getSample(1, 255) == 0, "pan left");
	Processor fir(Kind::firFilter); require(fir.prepare(48000, 256), "prepare FIR");
	audio.clear(); audio.setSample(0, 0, 1); render(fir, audio);
	float sum = 0; for (int i = 0; i < 65; ++i) { sum += audio.getSample(0, i);
		require(std::abs(audio.getSample(0, i) - audio.getSample(0, 64 - i)) < 1e-6f, "linear phase FIR"); }
	require(std::abs(sum - 1) < 1e-5f && fir.latencyFrames() == 32, "FIR DC gain and latency");
	for (Kind kind : {Kind::compressor, Kind::noiseGate, Kind::limiter}) {
		Processor dynamics(kind); require(dynamics.prepare(48000, 256), "prepare dynamics");
		for (int block = 0; block < 1000; ++block) {
			for (int channel = 0; channel < 2; ++channel) for (int i = 0; i < 256; ++i) audio.setSample(channel, i, kind == Kind::noiseGate ? 0.0001f : 1);
			render(dynamics, audio);
		}
		require(audio.getMagnitude(0, 256) < (kind == Kind::noiseGate ? 1e-6f : kind == Kind::limiter ? 0.95f : 0.5f), "dynamics steady-state attenuation");
	}
}
void biasAutomation()
{
	const juce::dsp::ProcessSpec spec{48000, 512, 2};
	Processor bias(Kind::bias);
	juce::dsp::Bias<float> reference;
	physical(bias, 0, 0.25f);
	require(bias.prepare(spec.sampleRate, spec.maximumBlockSize), "prepare Bias ramp");
	reference.prepare(spec);
	reference.setRampDurationSeconds(0.01);
	reference.setBias(0.25f);
	reference.reset();
	juce::AudioBuffer<float> actual(2, 512), expected(2, 512);
	const auto compare = [&](int frames) {
		actual.setSize(2, frames, false, false, true);
		expected.setSize(2, frames, false, false, true);
		for (int frame = 0; frame < frames; ++frame) {
			const float left = frame % 2 == 0 ? -0.0f : 0.125f;
			const float right = frame % 3 == 0 ? -0.125f : 0.0f;
			actual.setSample(0, frame, left);
			actual.setSample(1, frame, right);
			expected.setSample(0, frame, left);
			expected.setSample(1, frame, right);
		}
		render(bias, actual);
		juce::dsp::AudioBlock<float> expectedBlock(expected);
		reference.process(juce::dsp::ProcessContextReplacing<float>(expectedBlock));
		for (int channel = 0; channel < 2; ++channel) {
			for (int frame = 0; frame < frames; ++frame) {
				require(std::bit_cast<uint32_t>(actual.getSample(channel, frame))
					== std::bit_cast<uint32_t>(expected.getSample(channel, frame)), "Bias automation PCM");
			}
		}
	};
	compare(17);
	physical(bias, 0, -0.5f);
	reference.setBias(-0.5f);
	for (int frames : {127, 352, 1, 16, 512}) compare(frames);
	physical(bias, 0, 0.0f);
	reference.setBias(0.0f);
	compare(17);
	require(bias.reset(), "reset Bias ramp while moving");
	reference.reset();
	compare(19);
}
void pannerAutomation()
{
	using Rule = juce::dsp::PannerRule;
	const juce::dsp::ProcessSpec spec{48000, 256, 2};
	Processor panner(Kind::panner);
	juce::dsp::Panner<float> reference;
	physical(panner, 0, -0.75f);
	physical(panner, 1, static_cast<float>(Rule::squareRoot4p5dB));
	require(panner.prepare(spec.sampleRate, spec.maximumBlockSize), "prepare Panner automation");
	reference.prepare(spec);
	reference.setRule(Rule::squareRoot4p5dB);
	reference.setPan(-0.75f);
	reference.reset();
	juce::AudioBuffer<float> actual(2, 256), expected(2, 256);
	const auto compare = [&](int frames, float pan, Rule rule) {
		physical(panner, 0, pan);
		physical(panner, 1, static_cast<float>(rule));
		reference.setRule(rule);
		reference.setPan(pan);
		actual.setSize(2, frames, false, false, true);
		for (int frame = 0; frame < frames; ++frame) {
			actual.setSample(0, frame, frame % 2 == 0 ? -0.0f : 0.125f);
			actual.setSample(1, frame, frame % 3 == 0 ? -0.25f : 0.0f);
		}
		expected.makeCopyOf(actual, true);
		render(panner, actual);
		juce::dsp::AudioBlock<float> expectedBlock(expected);
		reference.process(juce::dsp::ProcessContextReplacing<float>(expectedBlock));
		for (int channel = 0; channel < 2; ++channel) {
			require(std::memcmp(actual.getReadPointer(channel), expected.getReadPointer(channel),
				static_cast<size_t>(frames) * sizeof(float)) == 0, "Panner automation PCM");
		}
	};
	compare(17, -0.75f, Rule::squareRoot4p5dB);
	compare(31, 0.125f, Rule::squareRoot4p5dB);
	compare(78, 0.125f, Rule::sin4p5dB);
	compare(1, -0.5f, Rule::linear);
	require(panner.reset(), "reset Panner while moving");
	reference.reset();
	compare(256, -0.5f, Rule::linear);
}

template <typename Dynamics>
void dynamicsAutomation(Kind kind)
{
	const juce::dsp::ProcessSpec spec{48000, 128, 2};
	auto processor = std::make_unique<Processor>(kind);
	auto reference = std::make_unique<Dynamics>();
	const auto &effect = effectSpec(kind);
	const auto configure = [&] {
		const auto setting = [&](uint32_t index) {
			return effect.parameters[index].physical(static_cast<float>(processor->parameter(index)));
		};
		reference->setThreshold(setting(0));
		if constexpr (requires { reference->setRatio(1.0F); }) {
			reference->setRatio(setting(1));
			reference->setAttack(setting(2));
			reference->setRelease(setting(3));
		} else {
			reference->setRelease(setting(1));
		}
	};
	const auto prepare = [&] {
		require(processor->prepare(spec.sampleRate, spec.maximumBlockSize), "prepare dynamics automation");
		reference->prepare(spec);
		configure();
		reference->reset();
	};
	prepare();
	juce::AudioBuffer<float> actual(2, 128), expected(2, 128);
	for (uint32_t block = 0u; block < 48u; ++block) {
		if (block == 12u) {
			require(processor->reset(), "seek while changing a dynamics control");
			reference->reset();
		}
		if (block == 24u) {
			const auto state = processor->saveState();
			processor = std::make_unique<Processor>(kind);
			reference = std::make_unique<Dynamics>();
			require(processor->loadState(state.getData(), state.getSize()), "restore dynamics automation preset");
			prepare();
		}
		const auto index = (block / 4u) % (effect.parameterCount - 1u);
		require(processor->setParameter(index, (block % 2u) == 0u ? 0.375 : 0.75), "change one dynamics control");
		configure();
		const int frames = std::array{1, 16, 63, 128}[block % 4u];
		actual.setSize(2, frames, false, false, true);
		for (int frame = 0; frame < frames; ++frame) {
			actual.setSample(0, frame, frame % 2 == 0 ? -0.0F : 0.125F);
			actual.setSample(1, frame, frame % 3 == 0 ? -0.5F : 0.00005F);
		}
		expected.makeCopyOf(actual, true);
		render(*processor, actual);
		juce::ScopedNoDenormals noDenormals;
		juce::dsp::AudioBlock<float> expectedBlock(expected);
		reference->process(juce::dsp::ProcessContextReplacing<float>(expectedBlock));
		for (int channel = 0; channel < 2; ++channel) {
			require(std::memcmp(actual.getReadPointer(channel), expected.getReadPointer(channel),
				static_cast<size_t>(frames) * sizeof(float)) == 0, "dynamics automation PCM");
		}
	}
}

void chorusTail()
{
	constexpr int blockSize = 128;
	struct Settings { double rate; float feedback; };
	const Settings cases[] = {{8000, 0}, {48000, 0}, {192000, 0}, {48000, 75}, {48000, -75}};
	for (const auto [rate, feedback] : cases) {
		Processor chorus(Kind::chorus);
		physical(chorus, 1, 0.0f);
		physical(chorus, 2, 50.0f);
		physical(chorus, 3, feedback);
		physical(chorus, 4, 100.0f);
		require(chorus.prepare(rate, blockSize), "prepare wet Chorus with a 50 ms delay");
		juce::AudioBuffer<float> audio(2, blockSize);
		audio.clear();
		audio.setSample(0, blockSize - 1, 0.5f);
		audio.setSample(1, blockSize - 1, -0.25f);
		render(chorus, audio);
		require(audio.getMagnitude(0, blockSize) == 0.0f, "wet Chorus waits for the delayed impulse");
		int lastEcho = 0;
		const int end = static_cast<int>(rate * (feedback == 0 ? 0.12 : 2.0));
		for (int start = 1; start < end; start += blockSize) {
			audio.clear();
			render(chorus, audio);
			for (int frame = 0; frame < blockSize; ++frame) {
				const float left = audio.getSample(0, frame);
				if (std::abs(left) > 0.0005f) {
					require(audio.getSample(1, frame) == -0.5f * left, "Chorus tail preserves stereo channels");
					lastEcho = start + frame;
				}
			}
		}
		if (feedback == 0) {
			require(std::abs(lastEcho - rate * 0.05) <= 1.0, "Chorus emits the delayed impulse after input ends");
		} else {
			require(lastEcho > rate, "Chorus feedback keeps producing audible echoes after one second");
		}
		require(std::ceil(chorus.tailSeconds() * rate) >= lastEcho, "reported Chorus tail covers the delayed impulse");
	}
	Processor chorus(Kind::chorus), gain(Kind::gain);
	const double withoutFeedback = chorus.tailSeconds();
	physical(chorus, 3, 95.0f);
	const double positiveFeedback = chorus.tailSeconds();
	physical(chorus, 3, -95.0f);
	require(positiveFeedback > withoutFeedback && chorus.tailSeconds() == positiveFeedback
		&& std::isfinite(positiveFeedback), "signed Chorus feedback extends its finite tail equally");
	require(gain.tailSeconds() == 0.0, "Gain has no tail");
}
int main()
{
	try {
		catalogue(); oracles(); biasAutomation(); pannerAutomation(); chorusTail();
		dynamicsAutomation<juce::dsp::Compressor<float>>(Kind::compressor);
		dynamicsAutomation<juce::dsp::NoiseGate<float>>(Kind::noiseGate);
		dynamicsAutomation<juce::dsp::Limiter<float>>(Kind::limiter);
		std::cout << "Catalogue, realtime, state, reset and independent PCM oracles passed\n";
		return 0;
	}
	catch (const std::exception &error) { std::cerr << error.what() << '\n'; return 1; }
}
