// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "StaffPad/TimeAndPitch.h"

#include <memory>

namespace soundscaper::tracktion_backend
{
std::unique_ptr<staffpad::TimeAndPitch> createStaffPadPitchProcessor(int fft, int width, int maximumBlock, int formantRate);
}
