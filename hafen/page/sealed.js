// A generated GUI is code from a model, or from a stranger's .vstai: it gets no network. It needs
// none, since everything it shows is in its one page.
//
// The policy stops whatever it would load or send. It is put before the whole page, not "into its
// head": a script could stand before that, and a comment could pretend to be it. Leaving for
// another address is stopped by the window around the frame (frame-src, hafen/page.py). WebRTC is
// covered by neither; Klanghafen takes it from every frame (core/ui/editor_native.cpp), and the
// line here does for a page that runs elsewhere (WebCLAP) what a page can do itself.
const policy = [
    "default-src 'none'",
    "script-src 'unsafe-inline' 'unsafe-eval' data: blob:", // some widget libraries use eval
    "style-src 'unsafe-inline' data: blob:",
    'img-src data: blob:',
    'font-src data: blob:',
    'media-src data: blob:',
    'connect-src data: blob:',
    'worker-src data: blob:',
    "form-action 'none'",
    "base-uri 'none'",
].join('; ');

// `html` behind the policy and `added`, the scripts and tags the plugin puts in front of it.
export function sealed(html, added) {
    return (/<!doctype/i.test(html) ? '<!DOCTYPE html>' : '') // without it a page is drawn differently
        + '<meta charset="utf-8">'
        + `<meta http-equiv="Content-Security-Policy" content="${policy}">`
        + '<script>delete window.RTCPeerConnection;delete window.webkitRTCPeerConnection</script>'
        + added + html;
}
