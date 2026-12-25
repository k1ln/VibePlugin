// Loads two VST3 plugins, gives both the same saved project and the same input, and compares what
// a DAW would see: class id, knob ids and names, knob values and the sound. Meant for the JUCE
// VibePlugin (old) against the one on Klanghafen (new). See hafen/test/old_vs_new.sh.
//   old_vs_new <old.vst3> <new.vst3> <document.vstai>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iterator>
#include <string>
#include <vector>

#include "public.sdk/source/common/memorystream.h"
#include "public.sdk/source/vst/utility/stringconvert.h"
#include "public.sdk/source/vst/hosting/eventlist.h"
#include "public.sdk/source/vst/hosting/hostclasses.h"
#include "public.sdk/source/vst/hosting/module.h"
#include "public.sdk/source/vst/hosting/parameterchanges.h"
#include "public.sdk/source/vst/hosting/plugprovider.h"
#include "public.sdk/source/vst/hosting/processdata.h"
#include "pluginterfaces/vst/ivstaudioprocessor.h"
#include "pluginterfaces/vst/ivsteditcontroller.h"
#include "pluginterfaces/vst/ivstprocesscontext.h"

using namespace Steinberg;

namespace Steinberg { FUnknown* gStandardPluginContext = new Vst::HostApplication(); }

namespace {

// A DAW listens: plugins rename their knobs through this.
struct Handler : Vst::IComponentHandler {
    tresult PLUGIN_API beginEdit(Vst::ParamID) override { return kResultOk; }
    tresult PLUGIN_API performEdit(Vst::ParamID, Vst::ParamValue) override { return kResultOk; }
    tresult PLUGIN_API endEdit(Vst::ParamID) override { return kResultOk; }
    tresult PLUGIN_API restartComponent(int32) override { return kResultOk; }
    tresult PLUGIN_API queryInterface(const TUID iid, void** obj) override
    {
        QUERY_INTERFACE(iid, obj, FUnknown::iid, Vst::IComponentHandler)
        QUERY_INTERFACE(iid, obj, Vst::IComponentHandler::iid, Vst::IComponentHandler)
        *obj = nullptr;
        return kNoInterface;
    }
    uint32 PLUGIN_API addRef() override { return 1; }
    uint32 PLUGIN_API release() override { return 1; }
};

struct Run {
    std::string classId, name, vendor, params, unnamed;
    std::vector<float> audio;
    std::string state;
};

constexpr int rate = 48000, block = 512, blocks = 280; // three seconds

bool run(const char* path, const std::string& state, Run& out)
{
    std::string error;
    auto module = VST3::Hosting::Module::create(path, error);
    if (!module) {
        std::printf("cannot load %s: %s\n", path, error.c_str());
        return false;
    }
    for (const auto& info : module->getFactory().classInfos()) {
        if (info.category() != kVstAudioEffectClass)
            continue;
        out.classId = info.ID().toString();
        out.name = info.name();
        out.vendor = info.vendor().empty() ? module->getFactory().info().vendor() : info.vendor();
        Vst::PlugProvider provider(module->getFactory(), info, true);
        if (!provider.initialize())
            return false;
        auto component = provider.getComponentPtr();
        auto controller = provider.getControllerPtr();
        FUnknownPtr<Vst::IAudioProcessor> processor(component);
        static Handler handler;
        controller->setComponentHandler(&handler);

        MemoryStream saved(const_cast<char*>(state.data()), static_cast<TSize>(state.size()));
        if (component->setState(&saved) != kResultOk) {
            std::printf("%s: setState failed\n", path);
            return false;
        }
        MemoryStream again(const_cast<char*>(state.data()), static_cast<TSize>(state.size()));
        controller->setComponentState(&again);

        if (std::getenv("SHOW"))
            std::printf("%d knobs, controller %p\n", controller ? controller->getParameterCount() : -1, static_cast<void*>(controller.get()));
        for (int32 i = 0; i < controller->getParameterCount(); ++i) {
            Vst::ParameterInfo p {};
            controller->getParameterInfo(i, p);
            std::string title;
            title = VST3::StringConvert::convert(p.title);
            if (std::getenv("SHOW") && (i < 14 || i > controller->getParameterCount() - 4))
                std::printf("  [%d] id %u '%s' flags %d\n", i, p.id, title.c_str(), p.flags);
            if (title == "Bypass" || title.rfind("MIDI", 0) == 0 || (p.flags & Vst::ParameterInfo::kIsBypass))
                continue;
            if (p.id >= 200000)
                continue; // the wrapper's MIDI controller parameters
            if (title.rfind("Param ", 0) == 0) {
                out.unnamed += std::to_string(p.id) + " ";
                continue;
            }
            char line[256];
            std::snprintf(line, sizeof line, "%u %s = %.4f\n", p.id, title.c_str(), controller->getParamNormalized(p.id));
            out.params += line;
        }

        const int32 inputs = component->getBusCount(Vst::kAudio, Vst::kInput);
        for (int32 i = 0; i < inputs; ++i)
            component->activateBus(Vst::kAudio, Vst::kInput, i, i == 0);
        component->activateBus(Vst::kAudio, Vst::kOutput, 0, true);
        const bool instrument = component->getBusCount(Vst::kEvent, Vst::kInput) > 0;
        if (instrument)
            component->activateBus(Vst::kEvent, Vst::kInput, 0, true);
        Vst::ProcessSetup setup { Vst::kRealtime, Vst::kSample32, block, rate };
        processor->setupProcessing(setup);
        component->setActive(true);
        processor->setProcessing(true);

        Vst::HostProcessData data;
        data.prepare(*component, block, Vst::kSample32);
        Vst::ProcessContext context {};
        context.sampleRate = rate;
        context.tempo = 120;
        context.state = Vst::ProcessContext::kTempoValid | Vst::ProcessContext::kProjectTimeMusicValid
            | Vst::ProcessContext::kPlaying;
        data.processContext = &context;
        Vst::EventList events;
        data.inputEvents = &events;
        Vst::ParameterChanges changes, outChanges;
        data.inputParameterChanges = &changes;
        data.outputParameterChanges = &outChanges;
        data.numSamples = block;

        for (int32 bus = 0; bus < data.numInputs; ++bus) // an unrouted sidechain is silent
            for (int c = 0; c < data.inputs[bus].numChannels; ++c)
                std::memset(data.inputs[bus].channelBuffers32[c], 0, sizeof(float) * block);
        unsigned noise = 1;
        for (int b = 0; b < blocks; ++b) {
            events.clear();
            // Notes at odd positions inside the block, with the sustain of a chord.
            const auto note = [&](int key, bool on, int at) {
                Vst::Event e {};
                e.sampleOffset = at;
                e.type = on ? Vst::Event::kNoteOnEvent : Vst::Event::kNoteOffEvent;
                if (on) e.noteOn = { 0, static_cast<int16>(key), 0.0f, 100.0f / 127.0f, 0, -1 };
                else e.noteOff = { 0, static_cast<int16>(key), 0.0f, -1, 0.0f };
                events.addEvent(e);
            };
            if (instrument && b == 4) note(48, true, 100);
            if (instrument && b == 60) note(55, true, 17);
            if (instrument && b == 120) { note(48, false, 40); note(55, false, 300); }
            if (instrument && b == 160) note(36, true, 0);
            if (instrument && b == 220) note(36, false, 511);
            if (data.numInputs > 0)
                for (int c = 0; c < data.inputs[0].numChannels; ++c)
                    for (int i = 0; i < block; ++i) {
                        noise = noise * 1664525u + 1013904223u;
                        data.inputs[0].channelBuffers32[c][i] = b < 200 ? static_cast<float>(noise >> 8) / 33554432.0f : 0.0f;
                    }
            context.projectTimeMusic = std::round(static_cast<double>(b) * block / rate * 2.0 * 2147483648.0) / 2147483648.0;
            context.projectTimeSamples = static_cast<int64>(b) * block;
            processor->process(data);
            for (int c = 0; c < 2; ++c)
                for (int i = 0; i < block; ++i)
                    out.audio.push_back(data.outputs[0].channelBuffers32[c][i]);
        }
        MemoryStream result;
        if (component->getState(&result) == kResultOk)
            out.state.assign(result.getData(), static_cast<std::size_t>(result.getSize()));
        processor->setProcessing(false);
        component->setActive(false);
        return true;
    }
    std::printf("%s: no audio plugin in it\n", path);
    return false;
}

} // namespace

int main(int argc, char** argv)
{
    if (argc != 4) {
        std::printf("usage: old_vs_new <old.vst3> <new.vst3> <document.vstai>\n");
        return 2;
    }
    Vst::PluginContextFactory::instance().setPluginContext(gStandardPluginContext); // for their messages
    std::ifstream in(argv[3], std::ios::binary);
    const std::string document { std::istreambuf_iterator<char>(in), {} };

    // The project as the JUCE plugin itself saves it, with JUCE's trailing bytes.
    Run first, older, newer, reopened;
    if (!run(argv[1], document, first) || !run(argv[1], first.state, older) || !run(argv[2], first.state, newer)
        || !run(argv[2], newer.state, reopened))
        return 1;

    int failed = 0;
    const auto expect = [&failed](bool ok, const char* what) {
        std::printf("  %s %s\n", ok ? "ok  " : "FAIL", what);
        failed += !ok;
    };
    double loudest = 0, apart = 0, again = 0;
    for (std::size_t i = 0; i < older.audio.size(); ++i) {
        loudest = std::max(loudest, std::fabs(static_cast<double>(older.audio[i])));
        apart = std::max(apart, std::fabs(static_cast<double>(older.audio[i]) - newer.audio[i]));
        again = std::max(again, std::fabs(static_cast<double>(newer.audio[i]) - reopened.audio[i]));
    }
    std::printf("%s: peak %.3f, old against new %.6f, saved by new and reopened %.6f\n", older.name.c_str(), loudest, apart, again);
    for (std::size_t i = 0; i < older.audio.size(); ++i)
        if (std::fabs(older.audio[i] - newer.audio[i]) > 1.0e-5f) {
            std::printf("       first apart in block %zu at frame %zu (%.6f / %.6f)\n", i / (2 * block), i % block,
                        older.audio[i], newer.audio[i]);
            break;
        }
    expect(older.classId == newer.classId, "same VST3 class id");
    if (older.classId != newer.classId)
        std::printf("       old %s\n       new %s\n", older.classId.c_str(), newer.classId.c_str());
    expect(older.name == newer.name && older.vendor == newer.vendor, "same name and vendor");
    expect(older.params == newer.params, "same knob ids, names and values");
    expect(loudest > 0.001, "the old plugin makes sound");
    expect(apart < 1.0e-4, "the new one sounds the same");
    expect(again < 1.0e-6, "what the new one saves opens the same");
    expect(older.unnamed == newer.unnamed, "same ids for the knobs the plugin does not use");
    if (older.params != newer.params || older.unnamed != newer.unnamed)
        std::printf("--- old\n%s(unused) %.200s\n--- new\n%s(unused) %.200s\n", older.params.c_str(), older.unnamed.c_str(),
                    newer.params.c_str(), newer.unnamed.c_str());
    return failed != 0;
}
