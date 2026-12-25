// A DAW project saved by the JUCE VibePlugin: the .vstai document as JSON, followed (in VST3) by
// JUCE's own few bytes. Its code, knobs and values are taken over; the whole document stays as the
// page's text, so prompts, history and presets are there too.
#include <algorithm>
#include <cstdio>
#include <locale>
#include <sstream>

#include <choc/text/choc_JSON.h>

#include "app.h"
#include "base64.h"

namespace hafen::app {
namespace {

std::string number(double value) // no locale
{
    std::ostringstream out;
    out.imbue(std::locale::classic());
    out.precision(17);
    out << value;
    return out.str();
}

double numberOf(const choc::value::ValueView& object, const char* key, double fallback)
{
    return object.hasObjectMember(key) ? object[key].getWithDefault<double>(fallback) : fallback;
}

} // namespace

bool importState(const std::string& state, Imported& out)
{
    const std::string text = state.substr(0, state.find('\0')); // JUCE's bytes start with zeros
    if (text.empty() || text.front() != '{')
        return false;
    try {
        const auto document = choc::json::parse(text);
        if (document.hasObjectMember("wasmBase64"))
            if (const auto wasm = fromBase64(std::string(document["wasmBase64"].getString())))
                out.wasm.assign(wasm->begin(), wasm->end());
        const bool hasParams = document.hasObjectMember("params") && document["params"].isArray();
        for (std::uint32_t i = 0; hasParams && i < document["params"].size(); ++i) {
            const auto p = document["params"][i];
            const int slot = static_cast<int>(numberOf(p, "index", -1));
            if (slot < 0 || slot > 63)
                continue;
            const double min = numberOf(p, "min", 0);
            double max = numberOf(p, "max", 1);
            if (!(min < max))
                max = min + 1;
            const double def = numberOf(p, "default", min);
            std::string name = p.hasObjectMember("name") ? std::string(p["name"].getString()) : std::string();
            std::replace(name.begin(), name.end(), '\t', ' ');
            std::replace(name.begin(), name.end(), '\n', ' ');
            out.description += std::to_string(slot) + '\t' + number(min) + '\t' + number(max) + '\t' + number(def)
                + "\t0\t" + name + "\t\t\n";
            out.values.emplace_back(slot, numberOf(p, "value", def));
        }
        out.document = text;
        return true;
    } catch (const std::exception& e) {
        std::fprintf(stderr, "vibeplugin: cannot read the saved project: %s\n", e.what());
        return false;
    }
}

} // namespace hafen::app
