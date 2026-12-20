// sidechain_host_test.cpp
// =====================================================================
//  Loads the BUILT VST3 the way a DAW does (JUCE's VST3 host), turns on its
//  "Sidechain" input bus, loads a .vstai into it and pushes real 4-channel
//  blocks (main L/R + sidechain L/R) through processBlock().
//
//    vstai_sidechain_host_test <plugin.vst3> <sidechain-probe.vstai>
//
//  The probe computes  out = main + 2 * sidechain, so the test can see exactly
//  what the DAW-side bus reached the DSP as. It also checks the bus layout the
//  plugin offers a host (the thing DAWs negotiate) and that an effect with the
//  sidechain disabled behaves exactly as before.
// =====================================================================

#include <juce_audio_processors/juce_audio_processors.h>
#include <cmath>
#include <iostream>
#include <memory>
#include <vector>

namespace
{
    int failures = 0;
    void check (bool ok, const juce::String& what)
    {
        std::cout << (ok ? "  ok   : " : "  FAIL : ") << what << "\n";
        if (! ok) ++failures;
    }
}

int main (int argc, char** argv)
{
    if (argc < 3) { std::cerr << "usage: vstai_sidechain_host_test <plugin.vst3> <probe.vstai>\n"; return 2; }

    juce::ScopedJuceInitialiser_GUI juceInit;
    juce::VST3PluginFormat fmt;

    juce::OwnedArray<juce::PluginDescription> descs;
    fmt.findAllTypesForFile (descs, argv[1]);
    check (descs.size() > 0, "the VST3 bundle is found and described");
    if (descs.isEmpty()) return 1;

    juce::String err;
    auto plugin = fmt.createInstanceFromDescription (*descs[0], 48000.0, 512, err);
    check (plugin != nullptr, "the VST3 loads  " + err);
    if (plugin == nullptr) return 1;

    std::cout << "[buses] what the plugin offers a DAW\n";
    check (plugin->getBusCount (true) == 2, "two input buses (main + sidechain), got " + juce::String (plugin->getBusCount (true)));
    check (plugin->getBusCount (false) == 1, "one output bus");
    auto* mainIn = plugin->getBus (true, 0);
    auto* scIn   = plugin->getBus (true, 1);
    check (mainIn != nullptr && mainIn->isEnabled(), "main input is on by default");
    check (scIn != nullptr && ! scIn->isEnabled(), "the sidechain input is OFF until the DAW routes something");
    check (scIn != nullptr && scIn->getName() == "Sidechain", "the bus is named \"Sidechain\" (what Cubase/FL list)");

    {   // layouts a DAW may ask for
        auto layout = plugin->getBusesLayout();
        layout.inputBuses.getReference (1) = juce::AudioChannelSet::stereo();
        check (plugin->checkBusesLayoutSupported (layout), "stereo main + stereo sidechain is accepted");
        layout.inputBuses.getReference (1) = juce::AudioChannelSet::mono();
        check (plugin->checkBusesLayoutSupported (layout), "stereo main + mono sidechain is accepted");
        layout.inputBuses.getReference (1) = juce::AudioChannelSet::disabled();
        check (plugin->checkBusesLayoutSupported (layout), "sidechain disabled is accepted");
        layout.inputBuses.getReference (1) = juce::AudioChannelSet::create5point1();
        check (! plugin->checkBusesLayoutSupported (layout), "a 5.1 sidechain is refused");
    }

    // load the probe document the way a saved session does
    juce::MemoryBlock doc;
    juce::File (argv[2]).loadFileAsData (doc);
    check (doc.getSize() > 0, "probe .vstai read");
    {   // A hosted VST3 takes its state in JUCE's host wrapper: XML with the component state as base64.
        juce::XmlElement head ("VST3PluginState");
        head.createNewChildElement ("IComponent")->addTextElement (doc.toBase64Encoding());
        juce::MemoryBlock wrapped;
        juce::AudioProcessor::copyXmlToBinary (head, wrapped);
        plugin->setStateInformation (wrapped.getData(), (int) wrapped.getSize());
    }

    const int n = 256;
    auto fill = [&] (juce::AudioBuffer<float>& b)
    {
        for (int i = 0; i < n; ++i)
        {
            b.setSample (0, i, 0.1f);  b.setSample (1, i, -0.1f);
            if (b.getNumChannels() >= 4) { b.setSample (2, i, 0.001f * (float) i); b.setSample (3, i, 0.5f); }
        }
    };

    std::cout << "[sidechain disabled] the effect behaves exactly as before\n";
    {
        plugin->setPlayConfigDetails (2, 2, 48000.0, 512);
        plugin->prepareToPlay (48000.0, 512);
        juce::AudioBuffer<float> b (2, n); juce::MidiBuffer m;
        fill (b);
        plugin->processBlock (b, m);
        check (std::abs (b.getSample (0, 50) - 0.1f) < 1e-6f && std::abs (b.getSample (1, 50) + 0.1f) < 1e-6f,
               "sidechain off -> the module sees silence there, main passes untouched");
        plugin->releaseResources();
    }

    std::cout << "[sidechain enabled] a routed stem reaches the DSP\n";
    {
        const bool on = scIn->enable (true);
        check (on && scIn->isEnabled(), "the DAW can enable the sidechain bus");
        check (plugin->getTotalNumInputChannels() == 4, "the host block is 4 channels in (main 2 + sidechain 2), got "
                                                          + juce::String (plugin->getTotalNumInputChannels()));
        plugin->prepareToPlay (48000.0, 512);

        juce::AudioBuffer<float> b (4, n); juce::MidiBuffer m;
        fill (b);
        plugin->processBlock (b, m);
        bool ok = true;
        for (int i = 0; i < n && ok; ++i)
            ok = std::abs (b.getSample (0, i) - (0.1f + 2 * 0.001f * (float) i)) < 1e-5f
              && std::abs (b.getSample (1, i) - (-0.1f + 1.0f)) < 1e-5f;
        check (ok, "out = main + 2 x sidechain, every frame, both channels (through the real VST3)");

        // second block: the sidechain goes quiet -> no stale audio
        for (int i = 0; i < n; ++i) { b.setSample (0, i, 0.1f); b.setSample (1, i, -0.1f); b.setSample (2, i, 0.0f); b.setSample (3, i, 0.0f); }
        plugin->processBlock (b, m);
        check (std::abs (b.getSample (0, 100) - 0.1f) < 1e-6f, "silent sidechain next block -> no stale audio");
        plugin->releaseResources();
    }

    std::cout << "[mono sidechain] a mono source feeds both channels\n";
    {
        auto layout = plugin->getBusesLayout();
        layout.inputBuses.getReference (1) = juce::AudioChannelSet::mono();
        const bool set = plugin->setBusesLayout (layout);
        check (set, "the DAW can switch the sidechain to mono");
        plugin->prepareToPlay (48000.0, 512);
        juce::AudioBuffer<float> b (3, n); juce::MidiBuffer m;
        for (int i = 0; i < n; ++i) { b.setSample (0, i, 0.1f); b.setSample (1, i, -0.1f); b.setSample (2, i, 0.25f); }
        plugin->processBlock (b, m);
        check (std::abs (b.getSample (0, 10) - 0.6f) < 1e-5f && std::abs (b.getSample (1, 10) - 0.4f) < 1e-5f,
               "mono sidechain reaches both channels");
        plugin->releaseResources();
    }

    // ---- optional: a real plugin that uses the sidechain (argv[3]), e.g. Bottom Lock -------------------
    if (argc >= 4)
    {
        std::cout << "[" << juce::File (argv[3]).getFileNameWithoutExtension() << "] ducking through the real VST3, kick on the sidechain\n";
        const double sr = 48000.0;
        const int block = 512, total = (int) (sr * 4);

        auto loadPlugin = [&] (bool scOn) -> std::unique_ptr<juce::AudioPluginInstance>
        {
            juce::String e;
            auto pl = fmt.createInstanceFromDescription (*descs[0], sr, block, e);
            if (pl == nullptr) return nullptr;
            juce::MemoryBlock d; juce::File (argv[3]).loadFileAsData (d);
            juce::XmlElement head ("VST3PluginState");
            head.createNewChildElement ("IComponent")->addTextElement (d.toBase64Encoding());
            juce::MemoryBlock wrapped; juce::AudioProcessor::copyXmlToBinary (head, wrapped);
            pl->setStateInformation (wrapped.getData(), (int) wrapped.getSize());
            if (scOn) pl->getBus (true, 1)->enable (true);
            pl->prepareToPlay (sr, block);
            return pl;
        };
        // bass (49 Hz, steady) + kick (58 Hz, 0.5 s on / 0.5 s off). The kick is in the master AND on the sidechain.
        auto bassAt = [&] (int i) { return 0.2f * (float) std::sin (2.0 * juce::MathConstants<double>::pi * 49.0 * i / sr); };
        auto kickAt = [&] (int i)
        {
            const double t = i / sr;
            return std::fmod (t, 1.0) < 0.5 ? 0.4f * (float) std::sin (2.0 * juce::MathConstants<double>::pi * 58.0 * t) : 0.0f;
        };
        auto render = [&] (juce::AudioPluginInstance& pl, bool feedSc)
        {
            std::vector<float> out ((size_t) total);
            juce::MidiBuffer m;
            const int ch = feedSc ? 4 : 2;
            for (int s0 = 0; s0 + block <= total; s0 += block)
            {
                juce::AudioBuffer<float> b (ch, block);
                for (int i = 0; i < block; ++i)
                {
                    const float v = bassAt (s0 + i) + kickAt (s0 + i);
                    b.setSample (0, i, v); b.setSample (1, i, v);
                    if (feedSc) { b.setSample (2, i, kickAt (s0 + i)); b.setSample (3, i, kickAt (s0 + i)); }
                }
                pl.processBlock (b, m);
                for (int i = 0; i < block; ++i) out[(size_t) (s0 + i)] = b.getSample (0, i);
            }
            return out;
        };
        // Hann-windowed single-bin level: tones 9 Hz apart do not leak into each other
        auto level = [&] (const std::vector<float>& x, double hz, double t0, double t1)
        {
            const int a0 = (int) (t0 * sr), b0 = (int) (t1 * sr);
            double re = 0, im = 0, ws = 0;
            for (int i = a0; i < b0; ++i)
            {
                const double w = 0.5 - 0.5 * std::cos (2 * juce::MathConstants<double>::pi * (i - a0) / (b0 - a0 - 1));
                const double ph = 2 * juce::MathConstants<double>::pi * hz * i / sr;
                re += w * x[(size_t) i] * std::cos (ph); im += w * x[(size_t) i] * std::sin (ph); ws += w;
            }
            return 2 * std::hypot (re, im) / ws;
        };
        auto db = [] (double r) { return 20 * std::log10 (std::max (r, 1e-12)); };

        auto plOn = loadPlugin (true);
        auto plOff = loadPlugin (false);
        check (plOn != nullptr && plOff != nullptr, "Bottom Lock loads in the real VST3");
        if (plOn != nullptr && plOff != nullptr)
        {
            const auto withSc = render (*plOn, true);       // sidechain bus on, kick routed to it
            const auto noSc   = render (*plOff, false);     // sidechain bus off: the same master, nothing routed

            bool same = true;
            for (int i = 0; i < total && same; ++i) same = std::abs (noSc[(size_t) i] - (bassAt (i) + kickAt (i))) < 1e-6f;
            check (same, "sidechain bus off: the master passes bit-exact");

            const double bassOn  = db (level (withSc, 49, 2.1, 2.45) / level (noSc, 49, 2.1, 2.45));
            const double bassOff = db (level (withSc, 49, 2.8, 2.98) / level (noSc, 49, 2.8, 2.98));
            const double kickKept = db (level (withSc, 58, 2.1, 2.45) / level (noSc, 58, 2.1, 2.45));
            std::cout << "         bass under kick " << bassOn << " dB, bass between kicks " << bassOff << " dB, kick " << kickKept << " dB\n";
            check (bassOn < -3.0, "the bass is ducked while the sidechain kick plays (" + juce::String (bassOn, 1) + " dB)");
            check (std::abs (bassOff) < 0.7, "...and recovers between kicks (" + juce::String (bassOff, 2) + " dB)");
            check (std::abs (kickKept) < 0.3, "the kick itself is not ducked by its own trigger (" + juce::String (kickKept, 2) + " dB)");
            bool finite = true;
            for (float v : withSc) if (! std::isfinite (v)) { finite = false; break; }
            check (finite, "output finite");
        }
    }

    std::cout << (failures == 0 ? "\nALL SIDECHAIN HOST TESTS PASSED\n" : "\n" + juce::String (failures) + " FAILED\n");
    return failures == 0 ? 0 : 1;
}
