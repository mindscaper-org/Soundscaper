# SPDX-License-Identifier: AGPL-3.0-only

function(soundscaper_prepare_staffpad source destination)
	file(READ "${source}/source-manifest.json" manifest)
	set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${source}/source-manifest.json")
	string(JSON count LENGTH "${manifest}" sourceFiles)
	math(EXPR last "${count} - 1")
	foreach(index RANGE ${last})
		string(JSON path GET "${manifest}" sourceFiles ${index} path)
		string(JSON expected GET "${manifest}" sourceFiles ${index} sha256)
		set(input "${source}/native/${path}")
		file(SHA256 "${input}" actual)
		if(NOT actual STREQUAL expected)
			message(FATAL_ERROR "StaffPad source hash mismatch for ${path}")
		endif()
		if(path MATCHES "^(StaffPad/(TimeAndPitch.cpp|VectorOps.h)|FormantShifter[.](h|cpp)|pffft/pffft[.]c)$")
			set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${input}")
		else()
			configure_file("${input}" "${destination}/${path}" COPYONLY)
		endif()
	endforeach()

	# MSVC C with /fp:strict rejects floating-point arithmetic in static initializers.
	set(relative "pffft/pffft.c")
	file(READ "${source}/native/${relative}" code)
	string(REPLACE "static const float taui_2 = 0.866025403784439f*2;"
		"static const float taui_2 = 1.732050807568878f;" configured "${code}")
	if(configured STREQUAL code)
		message(FATAL_ERROR "Requalify the StaffPad PFFFT scalar FFT initializer")
	endif()
	file(CONFIGURE OUTPUT "${destination}/${relative}" CONTENT "${configured}" @ONLY)

	# Match the phase restart of a fresh StaffPad session without allocating on seek.
	set(relative "StaffPad/TimeAndPitch.cpp")
	file(READ "${source}/native/${relative}" code)
	string(REPLACE "#include <cassert>" "#include <bit>\n#include <cassert>" code "${code}")
	string(REPLACE "    std::vector<std::complex<float> > v(size);\n" "" code "${code}")
	string(REPLACE [=[    generateRandomPhaseVector(
        d->random_phases.getPtr(0), _numBins, d->randomGenerator);
]=] "" code "${code}")
	string(REPLACE [=[void TimeAndPitch::reset()
{
]=] [=[void TimeAndPitch::reset()
{
    d->randomGenerator.seed(0);
    generateRandomPhaseVector(
        d->random_phases.getPtr(0), _numBins, d->randomGenerator);
]=] code "${code}")

	# Use the same seeded shuffle for every C++ standard library.
	string(REPLACE [=[    std::uniform_int_distribution<size_t> dis(0, n - 1);
    const auto middle = dis(d->randomGenerator);
]=] [=[    unsigned middle = 0;
    if (n > 1) {
        const auto mask = std::bit_ceil(static_cast<unsigned>(n)) - 1;
        do {
            middle = static_cast<unsigned>(d->randomGenerator()) & mask;
        } while (middle >= static_cast<unsigned>(n));
    }
]=] code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${relative}" CONTENT "${code}" @ONLY)

	set(relative "StaffPad/VectorOps.h")
	file(READ "${source}/native/${relative}" code)
	string(REPLACE "#if defined(_MSC_VER)" "#if !defined(STAFFPAD_SCALAR_ONLY) && defined(_MSC_VER)" code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${relative}" CONTENT "${code}" @ONLY)

	# Formant processing runs in the Tracktion callback. Prepare its reusable
	# interpolation scratch along with the FFT and other persistent buffers.
	set(relative "FormantShifter.h")
	file(READ "${source}/native/${relative}" code)
	string(REPLACE "    std::vector<float> mWeights;"
		"    std::vector<float> mWeights;\n    std::vector<float> mResampleScratch;" code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${relative}" CONTENT "${code}" @ONLY)

	set(relative "FormantShifter.cpp")
	file(READ "${source}/native/${relative}" code)
	string(REPLACE "size_t ResampleFreqDomain(float* x, size_t fftSize, double factor)"
		"size_t ResampleFreqDomain(float* x, size_t fftSize, double factor, std::vector<float>& tmp)" code "${code}")
	string(REPLACE "    std::vector<float> tmp(end);\n" "" code "${code}")
	string(REPLACE "    mWeights.resize(numBins);"
		"    mWeights.resize(numBins);\n    mResampleScratch.resize(numBins);" code "${code}")
	string(REPLACE "ResampleFreqDomain(mEnvelopeReal.data(), fftSize, factor)"
		"ResampleFreqDomain(mEnvelopeReal.data(), fftSize, factor, mResampleScratch)" code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${relative}" CONTENT "${code}" @ONLY)
endfunction()
