// macOS. Loads the built CLAP, gives it a project saved by the JUCE VibePlugin, opens its window
// and runs a script inside the real WebView. Prints what the script returns and saves a picture.
//   window_test <plugin.clap> <project: .vstai or saved state> <script.js> <picture.png>
// Given a .lv2 folder instead, it opens the window of that LV2 plugin, which takes no project.
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

#include <cmath>
#include <cstdio>
#include <cstring>
#include <dlfcn.h>
#include <fstream>
#include <functional>
#include <iterator>
#include <string>

#include <clap/clap.h>
#include <lv2/ui/ui.h>
#include <lv2/urid/urid.h>
#include <vector>

namespace {

bool wantsCallback = false;
const void* extension(const clap_host_t*, const char*) { return nullptr; }
void restart(const clap_host_t*) {}
void process(const clap_host_t*) {}
void callback(const clap_host_t*) { wantsCallback = true; }
const clap_host_t host { CLAP_VERSION, nullptr, "window_test", "VibePlugin", "", "1", extension, restart, process, callback };

struct Stream {
    std::string data;
    std::size_t at = 0;
};
int64_t read(const clap_istream_t* s, void* to, uint64_t size)
{
    auto& stream = *static_cast<Stream*>(s->ctx);
    const std::size_t n = std::min<std::size_t>(size, stream.data.size() - stream.at);
    std::memcpy(to, stream.data.data() + stream.at, n);
    stream.at += n;
    return static_cast<int64_t>(n);
}

uint32_t noEvents(const clap_input_events_t*) { return 0; }
const clap_event_header_t* noEvent(const clap_input_events_t*, uint32_t) { return nullptr; }
bool drop(const clap_output_events_t*, const clap_event_header_t*) { return true; }

double loudest = 0; // of the output since the script last asked

void audio(const clap_plugin_t* plugin, bool effect)
{
    static float in[2][512], side[2][512], out[2][512];
    static unsigned noise = 1;
    float* ins[2][2] = { { in[0], in[1] }, { side[0], side[1] } };
    float* outs[2] = { out[0], out[1] };
    for (int c = 0; c < 2; ++c)
        for (float& sample : in[c])
            sample = static_cast<float>((noise = noise * 1664525u + 1013904223u) >> 8) / 33554432.0f;
    clap_audio_buffer_t inputs[2] { { ins[0], nullptr, 2, 0, 0 }, { ins[1], nullptr, 2, 0, 0 } };
    clap_audio_buffer_t output { outs, nullptr, 2, 0, 0 };
    const clap_input_events_t events { nullptr, noEvents, noEvent };
    const clap_output_events_t sent { nullptr, drop };
    const clap_process_t data { -1, 512, nullptr, inputs, &output, effect ? 2u : 0u, 1, &events, &sent };
    plugin->process(plugin, &data);
    for (int c = 0; c < 2; ++c)
        for (const float sample : out[c])
            loudest = std::max(loudest, std::fabs(static_cast<double>(sample)));
}

// Runs the loop (the window, the page) and the audio for a while.
void pump(const clap_plugin_t* plugin, bool effect, double seconds)
{
    NSDate* end = [NSDate dateWithTimeIntervalSinceNow:seconds];
    while ([end timeIntervalSinceNow] > 0) {
        @autoreleasepool {
            [[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
            if (NSEvent* event = [NSApp nextEventMatchingMask:NSEventMaskAny untilDate:nil inMode:NSDefaultRunLoopMode dequeue:YES])
                [NSApp sendEvent:event];
        }
        audio(plugin, effect);
        if (wantsCallback) {
            wantsCallback = false;
            plugin->on_main_thread(plugin);
        }
    }
}

WKWebView* webViewIn(NSView* view)
{
    if ([view isKindOfClass:[WKWebView class]])
        return static_cast<WKWebView*>(view);
    for (NSView* child in view.subviews)
        if (WKWebView* found = webViewIn(child))
            return found;
    return nil;
}

// Runs the script in the page and saves a picture. `run` keeps the window and the audio going.
int inPage(WKWebView* web, char** argv, const std::function<void(double)>& run, bool loud)
{
    std::ifstream file(argv[3]);
    NSString* script = [NSString stringWithUTF8String:std::string { std::istreambuf_iterator<char>(file), {} }.c_str()];
    __block bool done = false;
    __block int status = 0;
    [web callAsyncJavaScript:script arguments:nil inFrame:nil inContentWorld:[WKContentWorld pageWorld]
           completionHandler:^(id value, NSError* error) {
               if (error) {
                   std::printf("script error: %s\n", error.description.UTF8String);
                   status = 1;
               } else if ([value isKindOfClass:[NSString class]]) {
                   std::printf("%s\n", [value UTF8String]);
               }
               done = true;
           }];
    for (int i = 0; i < 1200 && !done; ++i)
        run(0.1);
    if (!done) { // say how far it got: the script keeps its lines in window.__out
        [web evaluateJavaScript:@"(window.__out || []).join('\\n')" completionHandler:^(id value, NSError*) {
            std::printf("%s\nFAIL the script did not finish\n", [value isKindOfClass:[NSString class]] ? [value UTF8String] : "");
            done = true;
        }];
        for (int i = 0; i < 100 && !done; ++i)
            run(0.1);
        status = 1;
    }
    if (loud)
        std::printf("loudest output: %.4f\n", loudest);

    __block bool shot = false;
    [web takeSnapshotWithConfiguration:nil completionHandler:^(NSImage* image, NSError*) {
        NSBitmapImageRep* bitmap = image ? [NSBitmapImageRep imageRepWithData:image.TIFFRepresentation] : nil;
        [[bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}]
            writeToFile:[NSString stringWithUTF8String:argv[4]] atomically:YES];
        shot = true;
    }];
    for (int i = 0; i < 100 && !shot; ++i)
        run(0.05);

    return status;
}

LV2_URID urid(LV2_URID_Map_Handle handle, const char* uri)
{
    auto& known = *static_cast<std::vector<std::string>*>(handle);
    for (std::size_t i = 0; i < known.size(); ++i)
        if (known[i] == uri)
            return static_cast<LV2_URID>(i + 1);
    known.emplace_back(uri);
    return static_cast<LV2_URID>(known.size());
}

int lv2Window(char** argv)
{
    const std::string bundle = argv[1];
    std::ifstream listing(bundle + "/manifest.ttl");
    const std::string manifest { std::istreambuf_iterator<char>(listing), {} };
    const auto from = manifest.find("lv2:binary <") + 12, to = manifest.find('>', from);
    void* library = dlopen((bundle + "/" + manifest.substr(from, to - from)).c_str(), RTLD_NOW | RTLD_LOCAL);
    const auto entry = library ? reinterpret_cast<LV2UI_DescriptorFunction>(dlsym(library, "lv2ui_descriptor")) : nullptr;
    const LV2UI_Descriptor* descriptor = entry ? entry(0) : nullptr;
    if (!descriptor || manifest.find(std::string("<") + descriptor->URI + ">") == std::string::npos) {
        std::printf("FAIL the bundle's binary has no window of the plugin it lists\n");
        return 1;
    }
    NSWindow* window = [[NSWindow alloc] initWithContentRect:NSMakeRect(-4000, -4000, 980, 720)
                                                   styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
    std::vector<std::string> known;
    LV2_URID_Map map { &known, urid };
    LV2_Feature mapping { LV2_URID__map, &map }, parent { LV2_UI__parent, (__bridge void*) window.contentView };
    const LV2_Feature* const features[] { &mapping, &parent, nullptr };
    LV2UI_Widget widget = nullptr;
    const auto write = [](LV2UI_Controller, uint32_t, uint32_t, uint32_t, const void*) {};
    LV2UI_Handle ui = descriptor->instantiate(descriptor, "", bundle.c_str(), write, nullptr, &widget, features);
    [window orderFrontRegardless];
    WKWebView* web = ui ? webViewIn(window.contentView) : nil;
    if (!web) {
        std::printf("FAIL the LV2 window did not open\n");
        return 1;
    }
    const auto* idle = static_cast<const LV2UI_Idle_Interface*>(descriptor->extension_data(LV2_UI__idleInterface));
    const auto run = [&](double seconds) {
        NSDate* end = [NSDate dateWithTimeIntervalSinceNow:seconds];
        while ([end timeIntervalSinceNow] > 0) {
            @autoreleasepool {
                [[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
            }
            if (idle)
                idle->idle(ui);
        }
    };
    run(4.0);
    const int status = inPage(web, argv, run, false);
    descriptor->cleanup(ui);
    return status;
}

} // namespace

int main(int argc, char** argv)
{
    if (argc != 5) {
        std::printf("usage: window_test <plugin.clap> <project> <script.js> <picture.png>\n");
        return 2;
    }
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited]; // no dock icon, no focus
    if (std::string(argv[1]).ends_with(".lv2"))
        return lv2Window(argv);
    const std::string bundle = argv[1];
    const std::string name = [[[NSString stringWithUTF8String:argv[1]] lastPathComponent] stringByDeletingPathExtension].UTF8String;
    void* library = dlopen((bundle + "/Contents/MacOS/" + name).c_str(), RTLD_NOW | RTLD_LOCAL);
    if (!library) {
        std::printf("cannot load: %s\n", dlerror());
        return 1;
    }
    const auto* entry = static_cast<const clap_plugin_entry_t*>(dlsym(library, "clap_entry"));
    entry->init(bundle.c_str());
    const auto* factory = static_cast<const clap_plugin_factory_t*>(entry->get_factory(CLAP_PLUGIN_FACTORY_ID));
    const auto* descriptor = factory->get_plugin_descriptor(factory, 0);
    const clap_plugin_t* plugin = factory->create_plugin(factory, &host, descriptor->id);
    plugin->init(plugin);
    bool effect = true;
    for (const char* const* feature = descriptor->features; *feature; ++feature)
        effect = effect && std::strcmp(*feature, CLAP_PLUGIN_FEATURE_INSTRUMENT);

    std::ifstream in(argv[2], std::ios::binary);
    Stream project { { std::istreambuf_iterator<char>(in), {} } };
    const clap_istream_t stream { &project, read };
    const auto* state = static_cast<const clap_plugin_state_t*>(plugin->get_extension(plugin, CLAP_EXT_STATE));
    if (!project.data.empty() && !state->load(plugin, &stream))
        std::printf("the plugin did not take the project\n");
    plugin->activate(plugin, 48000, 512, 512);
    plugin->start_processing(plugin);

    const auto* gui = static_cast<const clap_plugin_gui_t*>(plugin->get_extension(plugin, CLAP_EXT_GUI));
    uint32_t width = 980, height = 720;
    gui->create(plugin, CLAP_WINDOW_API_COCOA, false);
    gui->get_size(plugin, &width, &height);
    NSWindow* window = [[NSWindow alloc] initWithContentRect:NSMakeRect(-4000, -4000, width, height)
                                                   styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
    clap_window_t parent { CLAP_WINDOW_API_COCOA, {} };
    parent.cocoa = (__bridge void*) window.contentView;
    gui->set_parent(plugin, &parent);
    gui->show(plugin);
    [window orderFrontRegardless];

    WKWebView* web = webViewIn(window.contentView);
    if (!web) {
        std::printf("no WebView\n");
        return 1;
    }
    pump(plugin, effect, 4.0);

    const int status = inPage(web, argv, [&](double seconds) { pump(plugin, effect, seconds); }, true);

    gui->destroy(plugin);
    plugin->stop_processing(plugin);
    plugin->deactivate(plugin);
    plugin->destroy(plugin);
    entry->deinit();
    return status;
}
