// Runs inside the frame of a generated GUI, after the bridge: what window.vstai can do with files.
// The frame is sandboxed, so it cannot save or keep anything itself; it asks the window (preview.js)
// with messages.
(function () {
    var v = window.vstai;
    var sample = window.__vstaiSample || null, listeners = [], waiting = {}, last = 0;

    function ask(what, content) {
        return new Promise(function (resolve, reject) {
            var id = ++last;
            waiting[id] = { resolve: resolve, reject: reject };
            parent.postMessage({ vstaiAsk: what, id: id, content: content }, '*');
        });
    }
    addEventListener('message', function (e) {
        var d = e.data;
        if (e.source !== parent || !d || !waiting[d.vstaiAnswer]) return;
        var w = waiting[d.vstaiAnswer];
        delete waiting[d.vstaiAnswer];
        if (d.error) w.reject(new Error(d.error));
        else w.resolve(d.result);
    });

    // The sound the code plays. The plugin keeps it in the DAW project.
    function tell(cb) { try { cb(sample); } catch (e) { console.error(e); } }
    v.onSample = function (cb) {
        if (typeof cb !== 'function') return;
        listeners.push(cb);
        if (sample) setTimeout(function () { tell(cb); }, 0);
    };
    v.getSample = function () { return ask('sample'); };
    v.loadSample = function (file, onProgress) {
        if (!file) return Promise.reject(new Error('No file given.'));
        var Context = window.AudioContext || window.webkitAudioContext;
        if (!Context) return Promise.reject(new Error('No AudioContext to decode audio.'));
        var context = new Context();
        return file.arrayBuffer().then(function (bytes) { return context.decodeAudioData(bytes); }).then(function (audio) {
            try { context.close(); } catch (e) {}
            var channels = [];
            for (var c = 0; c < Math.min(2, audio.numberOfChannels); c++) channels.push(audio.getChannelData(c).slice());
            return ask('load', { name: file.name || '', sampleRate: Math.round(audio.sampleRate), channels: channels });
        }).then(function (info) {
            sample = info;
            if (onProgress) { try { onProgress(1); } catch (e) {} }
            listeners.forEach(tell);
            return info;
        });
    };

    // A file for the user: the system's save dialog says where. `data` is a Blob, bytes or text.
    v.saveFile = function (name, data) {
        return Promise.resolve(data).then(function (content) {
            return ask('save', { name: String(name), blob: content instanceof Blob ? content : new Blob([content]) });
        });
    };

    // <a download> does nothing in a sandboxed frame: it saves through the window too.
    var blobs = {}, create = URL.createObjectURL, revoke = URL.revokeObjectURL, click = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = function (object) {
        var address = create.call(URL, object);
        if (object instanceof Blob) blobs[address] = object;
        return address;
    };
    URL.revokeObjectURL = function (address) { delete blobs[address]; revoke.call(URL, address); };
    function download(a) {
        if (!a.hasAttribute('download')) return false;
        var data = blobs[a.href] || (a.href.slice(0, 5) === 'data:' && fetch(a.href).then(function (r) { return r.blob(); }));
        if (data) v.saveFile(a.download || 'file', data).catch(function (e) { console.error(e); });
        return !!data;
    }
    addEventListener('click', function (e) {
        var a = e.target.closest && e.target.closest('a[download]');
        if (a && download(a)) e.preventDefault();
    }, true);
    HTMLAnchorElement.prototype.click = function () { // an anchor that was never put into the page
        if (this.isConnected || !download(this)) click.call(this);
    };
})();
