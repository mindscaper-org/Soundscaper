// SPDX-License-Identifier: AGPL-3.0-only

    std::vector<float> frequencies;
    for (float note = float (tablePerNumNotes) + 0.5f; note < 127; note += float (tablePerNumNotes))
        frequencies.push_back (getMidiNoteInHertz (note));

    using Shapes = std::array<float, 3>;
    std::vector<std::vector<Shapes>> tables (frequencies.size(), std::vector<Shapes> (size_t (tableSize)));
    const float pi = juce::MathConstants<float>::pi;
    for (int sample = 0; sample < tableSize; ++sample)
    {
        // Match JUCE LookupTableTransform's grid. Lower pitch bands add
        // harmonics to the same prefix in the original summation order.
        const auto phase = juce::jmap (float (sample), 0.0f, float (tableSize - 1), 0.0f, 1.0f);
        const auto radians = phase * 2 * pi;
        float triangleSum = 0.0f, sawSum = 0.0f;
        int harmonic = 1;
        for (size_t band = frequencies.size(); band-- > 0;)
        {
            while (frequencies[band] * float (harmonic) < sr / 2)
            {
                const auto term = std::sin (float (harmonic) * radians);
                sawSum += float (oddEven (harmonic)) * term / float (harmonic);
                if (harmonic % 2 != 0)
                    triangleSum += float (oddEven ((harmonic - 1) / 2)) / float (harmonic * harmonic) * term;
                ++harmonic;
            }
            tables[band][size_t (sample)] = { 8.0f / (pi * pi) * triangleSum, -2.0f / pi * sawSum, 2.0f / pi * sawSum };
        }
    }

    for (const auto& table : tables)
    {
        const auto create = [&] (size_t shape)
        {
            return new juce::dsp::LookupTableTransform<float> ([&] (float phase)
            {
                const auto sample = size_t (juce::roundToInt (phase * float (tableSize - 1)));
                return table[sample][shape];
            }, 0.0f, 1.0f, size_t (tableSize));
        };
        triangleFunctions.add (create (0));
        sawUpFunctions.add (create (1));
        sawDownFunctions.add (create (2));
    }
