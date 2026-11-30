// SPDX-License-Identifier: AGPL-3.0-only

#include "session_staffpad_pitch.h"
#include "FormantShifter.h"

#include <cmath>

namespace soundscaper::tracktion_backend
{
std::unique_ptr<staffpad::TimeAndPitch> createStaffPadPitchProcessor(int fft, int width, int maximumBlock, int formantRate)
{
	staffpad::TimeAndPitch::ShiftTimbreCb shiftTimbre;
	if (formantRate != 0)
	{
		auto shifter = std::make_shared<FormantShifter>(formantRate, .002);
		shifter->Reset(static_cast<std::size_t>(fft));
		shiftTimbre = [shifter = std::move(shifter)](double factor, std::complex<float>* spectrum, const float* power)
		{
			if (std::abs(factor - 1.0) > 1e-12) shifter->Process(power, spectrum, factor);
		};
	}
	auto processor = std::make_unique<staffpad::TimeAndPitch>(fft, true, std::move(shiftTimbre));
	processor->setup(width, maximumBlock);
	return processor;
}
}
