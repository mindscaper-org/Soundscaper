/* SPDX-License-Identifier: AGPL-3.0-only */
#include "processor.h"
#include <juce_audio_formats/juce_audio_formats.h>
#include <bit>
#include <cmath>

namespace soundscaper::effects {
namespace {
constexpr int magic = 0x534a4531; // SJE1, little endian, version 1
constexpr size_t fixedStateBytes = 5 * sizeof(uint32_t) + sizeof(uint64_t);
constexpr bool nativeFloatMatchesStateFormat = std::endian::native == std::endian::little
	&& sizeof(float) == sizeof(uint32_t);
bool validImpulse(const juce::AudioBuffer<float> &samples, double rate)
{
	if ((samples.getNumChannels() != 1 && samples.getNumChannels() != 2)
		|| samples.getNumSamples() < 1 || !std::isfinite(rate) || rate < 8000 || rate > 192000
		|| static_cast<size_t>(samples.getNumChannels()) * samples.getNumSamples() * sizeof(float)
			> maximumImpulseBytes) return false;
	for (int channel = 0; channel < samples.getNumChannels(); ++channel)
		for (int frame = 0; frame < samples.getNumSamples(); ++frame)
			if (!std::isfinite(samples.getSample(channel, frame))) return false;
	return true;
}

bool validNamedImpulse(Kind kind, const juce::AudioBuffer<float> &samples, double rate, const juce::String &name)
{
	return kind == Kind::convolution && name.getNumBytesAsUTF8() <= 1024 && validImpulse(samples, rate);
}
}

bool Processor::setImpulse(const juce::AudioBuffer<float> &samples, double sampleRate, const juce::String &name)
{
	std::lock_guard lock(controlMutex);
	if (!validNamedImpulse(kind, samples, sampleRate, name)) return false;
	Impulse next;
	next.samples.makeCopyOf(samples); next.sampleRate = sampleRate; next.name = name;
	return installImpulse(std::move(next));
}

bool Processor::installImpulse(Impulse &&next)
{
	if (!publish(next)) return false;
	impulse = std::move(next);
	impulseDuration.store(impulse.samples.getNumSamples() / impulse.sampleRate);
	return true;
}

bool Processor::loadImpulseFile(const juce::File &file, juce::String &error)
{
	if (!file.existsAsFile() || file.getSize() > 64 * 1024 * 1024) {
		error = "Choose a WAV or AIFF impulse response smaller than 64 MiB."; return false;
	}
	juce::AudioFormatManager formats;
	formats.registerFormat(new juce::WavAudioFormat(), true);
	formats.registerFormat(new juce::AiffAudioFormat(), false);
	std::unique_ptr<juce::AudioFormatReader> reader(formats.createReaderFor(file));
	if (reader == nullptr || reader->numChannels < 1 || reader->numChannels > 2
		|| reader->lengthInSamples < 1
		|| static_cast<uint64_t>(reader->lengthInSamples) > maximumImpulseBytes / (reader->numChannels * sizeof(float))) {
		error = "Choose a mono or stereo WAV/AIFF impulse response with at most 8 MiB of decoded audio."; return false;
	}
	Impulse next{
		juce::AudioBuffer<float>(static_cast<int>(reader->numChannels), static_cast<int>(reader->lengthInSamples)),
		reader->sampleRate, file.getFileName(),
	};
	const bool decoded = reader->read(&next.samples, 0, next.samples.getNumSamples(), 0, true, true);
	const std::lock_guard lock(controlMutex);
	if (!decoded || !validNamedImpulse(kind, next.samples, next.sampleRate, next.name) || !installImpulse(std::move(next))) {
		error = "The impulse response could not be prepared."; return false;
	}
	error.clear(); return true;
}

juce::MemoryBlock Processor::saveState() const
{
	std::lock_guard lock(controlMutex);
	const auto channels = impulse.samples.getNumChannels();
	const auto frames = impulse.samples.getNumSamples();
	const auto planeBytes = static_cast<size_t>(frames) * sizeof(uint32_t);
	const auto nameBytes = impulse.name.getNumBytesAsUTF8();
	const auto size = fixedStateBytes + parameterCount() * sizeof(uint32_t) + nameBytes + channels * planeBytes;
	juce::MemoryBlock bytes(size, false);
	juce::MemoryOutputStream out(bytes.getData(), bytes.getSize());
	out.writeInt(magic); out.writeInt(static_cast<int>(kind));
	for (uint32_t index = 0; index < parameterCount(); ++index) out.writeFloat(static_cast<float>(parameter(index)));
	out.writeDouble(impulse.sampleRate);
	out.writeInt(channels); out.writeInt(frames);
	const auto name = impulse.name.toUTF8();
	out.writeInt(static_cast<int>(nameBytes));
	out.write(name.getAddress(), nameBytes);
	for (int channel = 0; channel < channels; ++channel) {
		// SJE1 stores little-endian 32-bit samples in channel order.
		if constexpr (nativeFloatMatchesStateFormat) {
			out.write(impulse.samples.getReadPointer(channel), planeBytes);
		} else {
			for (int frame = 0; frame < frames; ++frame)
				out.writeFloat(impulse.samples.getSample(channel, frame));
		}
	}
	if (out.getDataSize() != bytes.getSize()) return {};
	return bytes;
}

bool Processor::loadState(const void *bytes, size_t length)
{
	std::lock_guard lock(controlMutex);
	const size_t minimum = fixedStateBytes + parameterCount() * sizeof(float);
	if (bytes == nullptr || length < minimum || length > maximumImpulseBytes + 2048) return false;
	juce::MemoryInputStream in(bytes, length, false);
	if (in.readInt() != magic || in.readInt() != static_cast<int>(kind)) return false;
	ParameterValues values{};
	for (uint32_t index = 0; index < parameterCount(); ++index) {
		values[index] = in.readFloat();
		if (!std::isfinite(values[index]) || values[index] < 0 || values[index] > 1) return false;
	}
	Impulse next;
	next.sampleRate = in.readDouble();
	const int channels = in.readInt(), frames = in.readInt(), nameLength = in.readInt();
	if (!std::isfinite(next.sampleRate) || next.sampleRate < 8000 || next.sampleRate > 192000
		|| frames < 0 || channels < 0 || channels > 2 || nameLength < 0 || nameLength > 1024
		|| (frames == 0 ? channels != 0 : channels == 0)
		|| (kind != Kind::convolution && frames != 0)) return false;
	const auto sampleBytes = static_cast<uint64_t>(channels) * static_cast<uint64_t>(frames) * sizeof(float);
	if (sampleBytes > maximumImpulseBytes
		|| static_cast<uint64_t>(in.getNumBytesRemaining()) != sampleBytes + static_cast<uint64_t>(nameLength)) return false;
	juce::MemoryBlock name(static_cast<size_t>(nameLength));
	if (nameLength > 0 && (in.read(name.getData(), nameLength) != nameLength
		|| !juce::CharPointer_UTF8::isValidString(static_cast<const char *>(name.getData()), nameLength))) return false;
	if (nameLength > 0) next.name = juce::String::fromUTF8(static_cast<const char *>(name.getData()), nameLength);
	if (frames > 0) {
		next.samples.setSize(channels, frames);
		for (int channel = 0; channel < channels; ++channel) {
			if constexpr (nativeFloatMatchesStateFormat) {
				const int planeBytes = frames * static_cast<int>(sizeof(float));
				if (in.read(next.samples.getWritePointer(channel), planeBytes) != planeBytes) return false;
			} else {
				for (int frame = 0; frame < frames; ++frame) next.samples.setSample(channel, frame, in.readFloat());
			}
		}
		if (!validImpulse(next.samples, next.sampleRate)) return false;
	}
	ParameterValues previous{};
	for (uint32_t index = 0; index < parameterCount(); ++index) {
		previous[index] = static_cast<float>(parameter(index));
		setParameter(index, values[index]);
	}
	if (!publish(next)) {
		for (uint32_t index = 0; index < parameterCount(); ++index) setParameter(index, previous[index]);
		return false;
	}
	impulse = std::move(next);
	impulseDuration.store(impulse.samples.getNumSamples() / impulse.sampleRate);
	return true;
}

double Processor::tailSeconds() const
{
	if (kind == Kind::reverb) return parameter(4) >= 0.5 ? std::numeric_limits<double>::infinity() : 20;
	if (kind == Kind::chorus) {
		const auto &spec = effectSpec(kind);
		const double centreMs = spec.parameters[2].physical(static_cast<float>(parameter(2)));
		const double feedback = std::abs(spec.parameters[3].physical(static_cast<float>(parameter(3))) / 100.0);
		const double repeats = feedback > 0 ? std::ceil(std::log(0.001) / std::log(feedback)) : 1;
		// Cover JUCE's full 10 ms modulation range, interpolation and the next-sample feedback path.
		const double cycleSeconds = (centreMs + 10.0) / 1000.0 + 2.0 / std::max(rate, 8000.0);
		return 0.05 + cycleSeconds * repeats; // Include JUCE's 50 ms feedback ramp.
	}
	if (kind == Kind::delay) {
		const auto &spec = effectSpec(kind);
		const double seconds = spec.parameters[0].physical(static_cast<float>(parameter(0))) / 1000;
		const double feedback = spec.parameters[1].physical(static_cast<float>(parameter(1))) / 100;
		return seconds * (feedback > 0 ? std::ceil(std::log(0.001) / std::log(feedback)) : 1);
	}
	if (kind == Kind::firFilter) return rate > 0 ? 64 / rate : 0;
	if (kind != Kind::convolution) return 0;
	const double duration = impulseDuration.load();
	return duration > 0 ? duration + parameter(1) : 0;
}
juce::String Processor::impulseName() const
{
	std::lock_guard lock(controlMutex);
	return impulse.name;
}
}
