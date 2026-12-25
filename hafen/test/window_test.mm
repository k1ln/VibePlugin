// macOS. Loads the built CLAP, gives it a project saved by the JUCE VibePlugin, opens its window
// and runs a script inside the real WebView. Prints what the script returns and saves a picture.
//   window_test <plugin.clap> <project: .vstai or saved state> <script.js> <picture.png>
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

#include <cmath>
#include <cstdio>
#include <cstring>
#include <dlfcn.h>
#include <fstream>
#include <iterator>
#include <string>

#include <clap/clap.h>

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

} // namespace

int main(int argc, char** argv)
{
    if (argc != 5) {
        std::printf("usage: window_test <plugin.clap> <project> <script.js> <picture.png>\n");
        return 2;
    }
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited]; // no dock icon, no focus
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
    for (int i = 0; i < 600 && !done; ++i)
        pump(plugin, effect, 0.1);
    if (!done)
        status = 1;
    std::printf("loudest output: %.4f\n", loudest);

    __block bool shot = false;
    [web takeSnapshotWithConfiguration:nil completionHandler:^(NSImage* image, NSError*) {
        NSBitmapImageRep* bitmap = image ? [NSBitmapImageRep imageRepWithData:image.TIFFRepresentation] : nil;
        [[bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}]
            writeToFile:[NSString stringWithUTF8String:argv[4]] atomically:YES];
        shot = true;
    }];
    for (int i = 0; i < 100 && !shot; ++i)
        pump(plugin, effect, 0.05);

    gui->destroy(plugin);
    plugin->stop_processing(plugin);
    plugin->deactivate(plugin);
    plugin->destroy(plugin);
    entry->deinit();
    return status;
}
