// VibePlugin's sound code (src/WasmAbi.h) as a Klanghafen engine: init/process with planar buffers
// 8192 frames apart, parameters written into the module's memory, notes by MIDI number and pitch.
// What the JUCE host did around it (sustain pedal, tempo in slot 63, sidechain) is done here.
#include <algorithm>
#include <bitset>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>

#include <wasmtime.h>

#include "app.h"

namespace hafen::app {
namespace {

constexpr std::uint32_t stride = 8192, maxSampleFrames = 48000 * 300;
constexpr int tempoSlot = 63, pitchBend = 128, pressure = 129, displaySlots = 16;

class VibeEngine final : public Engine {
public:
    ~VibeEngine() override
    {
        if (store_) wasmtime_store_delete(store_);
        if (module_) wasmtime_module_delete(module_);
        if (engine_) wasm_engine_delete(engine_);
    }

    // False if the module is not VibePlugin code or cannot be run.
    bool load(const std::uint8_t* wasm, std::size_t size)
    {
        wasm_config_t* config = wasm_config_new();
        wasmtime_config_signals_based_traps_set(config, false); // no signal handlers in a DAW
        wasmtime_config_macos_use_mach_ports_set(config, false);
        wasmtime_config_max_wasm_stack_set(config, 128 * 1024);
        wasmtime_config_parallel_compilation_set(config, false);
        engine_ = wasm_engine_new_with_config(config);
        if (!check(wasmtime_module_new(engine_, wasm, size, &module_), nullptr))
            return false;
        store_ = wasmtime_store_new(engine_, nullptr, nullptr);
        context_ = wasmtime_store_context(store_);
        wasm_trap_t* trap = nullptr;
        wasmtime_error_t* error = wasmtime_instance_new(context_, module_, nullptr, 0, &instance_, &trap);
        if (!check(error, trap))
            return false;

        wasmtime_extern_t memory;
        if (!find("memory", memory) || memory.kind != WASMTIME_EXTERN_MEMORY)
            return false;
        memory_ = memory.of.memory;
        optional(noteOn_, "noteOn", "iff:");
        optional(noteOff_, "noteOff", "i:");
        optional(control_, "controlChange", "if:");
        optional(transport_, "transport", "idf:");
        optional(display_, "getDisplayPtr", ":i");
        optional(sidechain_, "getSidechainPtr", ":i");
        optional(samplePtr_, "getSamplePtr", ":i");
        optional(sampleCapacity_, "getSampleCapacity", ":i");
        optional(sampleInfo_, "setSampleInfo", "iif:");
        return optional(init_, "init", "fii:") && optional(process_, "process", "i:")
            && optional(inputPtr_, "getInputPtr", ":i") && optional(outputPtr_, "getOutputPtr", ":i")
            && optional(paramsPtr_, "getParamsPtr", ":i") && optional(numParams_, "getNumParams", ":i");
    }

    bool prepare(float sampleRate, const Layout& layout) override
    {
        inputs_ = outputs_ = 0;
        for (const int channels : layout.inputs) inputs_ += channels;
        for (const int channels : layout.outputs) outputs_ += channels;
        mainInputs_ = layout.inputs.empty() ? 0 : layout.inputs[0];

        wasmtime_val_raw_t args[3] {};
        args[0].f32 = sampleRate;
        args[1].i32 = static_cast<int>(stride);
        args[2].i32 = std::min(outputs_, 2);
        if (!call(init_, args, 3))
            return false;
        in_ = address(inputPtr_);
        out_ = address(outputPtr_);
        params_ = address(paramsPtr_);
        count_ = std::min<std::uint32_t>(address(numParams_), 64);
        // A sidechain buffer that does not fit in the memory is left alone.
        side_ = sidechain_.present ? address(sidechain_) : 0;
        if (side_ && !inside(side_, std::uint64_t { stride } * 2 * sizeof(float)))
            side_ = 0;
        shown_ = display_.present ? address(display_) : 0;
        for (std::uint32_t i = 0; i < count_; ++i)
            write(params_ + i * 4, 0); // parameters the plugin does not name are 0, as before
        held_.reset();
        sustained_.reset();
        pedal_ = tempoTaken_ = false;
        return ok_ && input(0) != nullptr && output(0) != nullptr;
    }

    bool setParam(int slot, float value) override
    {
        if (ok_ && slot >= 0 && static_cast<std::uint32_t>(slot) < count_)
            write(params_ + static_cast<std::uint32_t>(slot) * 4, value);
        tempoTaken_ |= slot == tempoSlot; // a knob of the plugin's own comes before the tempo
        return ok_;
    }

    bool noteOn(int, int, int key, float velocity) override
    {
        if (!noteOn_.present || key < 0 || key > 127)
            return ok_;
        if (sustained_[static_cast<std::size_t>(key)]) { // sounds only because of the pedal: again
            release(key);
            sustained_[static_cast<std::size_t>(key)] = false;
        }
        held_[static_cast<std::size_t>(key)] = true;
        wasmtime_val_raw_t args[3] {};
        args[0].i32 = key;
        args[1].f32 = static_cast<float>(440.0 * std::pow(2.0, (key - 69) / 12.0)); // as before, to the bit
        args[2].f32 = velocity;
        return call(noteOn_, args, 3);
    }

    bool noteOff(int, int, int key, float) override
    {
        if (key < 0 || key > 127)
            return key < 0 ? releaseAll() : ok_;
        const auto k = static_cast<std::size_t>(key);
        held_[k] = false;
        if (pedal_)
            sustained_[k] = true;
        else
            release(key);
        return ok_;
    }

    bool midi(int status, int data1, int data2) override
    {
        const int kind = status & 0xf0;
        if (kind == 0xb0) {
            if (data1 == 64) {
                pedal_ = data2 >= 64;
                if (!pedal_) {
                    for (int key = 0; key < 128; ++key)
                        if (sustained_[static_cast<std::size_t>(key)] && !held_[static_cast<std::size_t>(key)])
                            release(key);
                    sustained_.reset();
                }
                return ok_;
            }
            if (data1 == 120 || data1 == 123) {
                pedal_ = false;
                return releaseAll();
            }
            return control(data1, static_cast<float>(data2) / 127.0f);
        }
        if (kind == 0xe0)
            return control(pitchBend, std::clamp(static_cast<float>(((data2 << 7) | data1) - 8192) / 8192.0f, -1.0f, 1.0f));
        if (kind == 0xd0)
            return control(pressure, static_cast<float>(data1) / 127.0f);
        return ok_;
    }

    bool reset() override
    {
        pedal_ = false;
        return releaseAll();
    }

    bool transport(const Transport& t) override
    {
        if (count_ > tempoSlot && !tempoTaken_)
            write(params_ + tempoSlot * 4, static_cast<float>(t.tempo));
        if (!transport_.present)
            return ok_;
        wasmtime_val_raw_t args[3] {};
        args[0].i32 = t.playing;
        args[1].f64 = t.beats;
        args[2].f32 = static_cast<float>(t.tempo);
        return call(transport_, args, 3);
    }

    bool display(float* into) override
    {
        if (!ok_ || !shown_ || !inside(shown_, displaySlots * sizeof(float)))
            return false;
        std::memcpy(into, base() + shown_, displaySlots * sizeof(float));
        return true;
    }

    int sampleCapacity() override
    {
        if (!samplePtr_.present || !sampleCapacity_.present || !sampleInfo_.present)
            return 0;
        return static_cast<int>(std::min(address(sampleCapacity_), maxSampleFrames));
    }

    bool loadSample(const float* planar, int channels, int frames, float rate) override
    {
        const auto capacity = static_cast<std::uint32_t>(sampleCapacity());
        const std::uint32_t at = capacity ? address(samplePtr_) : 0;
        if (!capacity || channels < 1 || channels > 2 || frames < 1
            || !inside(at, std::uint64_t { capacity } * static_cast<std::uint64_t>(channels) * sizeof(float)))
            return false;
        const std::size_t kept = std::min<std::size_t>(static_cast<std::size_t>(frames), capacity);
        for (int c = 0; c < channels; ++c)
            std::memcpy(base() + at + static_cast<std::size_t>(c) * capacity * sizeof(float),
                        planar + static_cast<std::size_t>(c) * static_cast<std::size_t>(frames), kept * sizeof(float));
        wasmtime_val_raw_t args[3] {};
        args[0].i32 = static_cast<int>(kept);
        args[1].i32 = channels;
        args[2].f32 = rate;
        return call(sampleInfo_, args, 3);
    }

private:
    struct Function {
        wasmtime_func_t func {};
        bool present = false;
    };

    // Input channels after the main bus are the sidechain.
    float* input(int channel) override
    {
        if (channel < mainInputs_)
            return pointer(in_ + static_cast<std::uint32_t>(channel) * stride * 4);
        return side_ ? pointer(side_ + static_cast<std::uint32_t>(channel - mainInputs_) * stride * 4) : unused_;
    }
    float* output(int channel) override { return pointer(out_ + static_cast<std::uint32_t>(channel) * stride * 4); }

    bool run(int frames) override
    {
        if (!mainInputs_) // an instrument hears silence, not what was there
            for (std::uint32_t c = 0; c < 2; ++c)
                if (float* buffer = pointer(in_ + c * stride * 4))
                    std::memset(buffer, 0, sizeof(float) * static_cast<std::size_t>(frames));
        wasmtime_val_raw_t arg {};
        arg.i32 = frames;
        return call(process_, &arg, 1);
    }

    void release(int key)
    {
        if (!noteOff_.present)
            return;
        wasmtime_val_raw_t arg {};
        arg.i32 = key;
        call(noteOff_, &arg, 1);
    }

    bool releaseAll()
    {
        for (int key = 0; key < 128; ++key)
            if (held_[static_cast<std::size_t>(key)] || sustained_[static_cast<std::size_t>(key)])
                release(key);
        held_.reset();
        sustained_.reset();
        return ok_;
    }

    bool control(int number, float value)
    {
        if (!control_.present)
            return ok_;
        wasmtime_val_raw_t args[2] {};
        args[0].i32 = number;
        args[1].f32 = value;
        return call(control_, args, 2);
    }

    std::uint8_t* base() { return wasmtime_memory_data(context_, &memory_); }
    bool inside(std::uint32_t at, std::uint64_t bytes)
    {
        return std::uint64_t { at } + bytes <= wasmtime_memory_data_size(context_, &memory_);
    }
    float* pointer(std::uint32_t at)
    {
        return ok_ && at % 4 == 0 && inside(at, sizeof(float) * HAFEN_MAX_FRAMES)
            ? reinterpret_cast<float*>(base() + at) : nullptr;
    }
    void write(std::uint32_t at, float value)
    {
        if (inside(at, 4))
            std::memcpy(base() + at, &value, 4);
    }
    std::uint32_t address(Function& function)
    {
        wasmtime_val_raw_t result {};
        if (!call(function, &result, 1))
            return 0;
        return static_cast<std::uint32_t>(result.i32);
    }

    bool call(Function& function, wasmtime_val_raw_t* args, std::size_t count)
    {
        if (!ok_ || !function.present)
            return false;
        wasm_trap_t* trap = nullptr;
        wasmtime_error_t* error = wasmtime_func_call_unchecked(context_, &function.func, args, count, &trap);
        return ok_ = check(error, trap);
    }

    bool find(const char* name, wasmtime_extern_t& out)
    {
        return wasmtime_instance_export_get(context_, &instance_, name, std::strlen(name), &out);
    }

    // True if the module has the function with this signature (i, f = 32 bit, d = f64).
    bool optional(Function& out, const char* name, const char* signature)
    {
        wasmtime_extern_t item;
        if (!find(name, item) || item.kind != WASMTIME_EXTERN_FUNC)
            return false;
        wasm_functype_t* type = wasmtime_func_type(context_, &item.of.func);
        std::string found;
        const auto append = [&found](const wasm_valtype_vec_t* values) {
            for (std::size_t i = 0; i < values->size; ++i) {
                const auto kind = wasm_valtype_kind(values->data[i]);
                found += kind == WASM_I32 ? 'i' : kind == WASM_F32 ? 'f' : kind == WASM_F64 ? 'd' : '?';
            }
        };
        append(wasm_functype_params(type));
        found += ':';
        append(wasm_functype_results(type));
        wasm_functype_delete(type);
        if (found != signature)
            return false;
        out = { item.of.func, true };
        return true;
    }

    static bool check(wasmtime_error_t* error, wasm_trap_t* trap)
    {
        if (!error && !trap)
            return true;
        wasm_byte_vec_t message;
        if (error) {
            wasmtime_error_message(error, &message);
            wasmtime_error_delete(error);
        } else {
            wasm_trap_message(trap, &message);
            wasm_trap_delete(trap);
        }
        std::fprintf(stderr, "vibeplugin: %.*s\n", static_cast<int>(message.size), message.data);
        wasm_byte_vec_delete(&message);
        return false;
    }

    wasm_engine_t* engine_ = nullptr;
    wasmtime_module_t* module_ = nullptr;
    wasmtime_store_t* store_ = nullptr;
    wasmtime_context_t* context_ = nullptr;
    wasmtime_instance_t instance_ {};
    wasmtime_memory_t memory_ {};
    Function init_, process_, inputPtr_, outputPtr_, paramsPtr_, numParams_, noteOn_, noteOff_, control_,
        transport_, display_, sidechain_, samplePtr_, sampleCapacity_, sampleInfo_;
    std::uint32_t in_ = 0, out_ = 0, params_ = 0, count_ = 0, side_ = 0, shown_ = 0;
    int mainInputs_ = 0;
    float unused_[HAFEN_MAX_FRAMES] {};
    std::bitset<128> held_, sustained_;
    bool pedal_ = false, ok_ = true, tempoTaken_ = false;
};

} // namespace

std::unique_ptr<Engine> makeEngine(const std::uint8_t* wasm, std::size_t size)
{
    auto engine = std::make_unique<VibeEngine>();
    if (!engine->load(wasm, size))
        return nullptr;
    return engine;
}

} // namespace hafen::app
