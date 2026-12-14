/** Where `buildFrameDoc` puts the frame's boot data ({ nonce, theme, context }) as JSON. */
export const BOOT_PLACEHOLDER = '/*SENNIT_BOOT*/null'

/**
 * The first script in every plugin frame. It defines `window.sennit`: each call posts `{ sennit: nonce, id, call }` to the
 * page (target '*', since the frame's origin is opaque) and settles on the page's reply with the same id. Only messages
 * from the parent with this frame's nonce are heeded; a `{ sennit: nonce, theme }` message updates `sennit.theme` and
 * calls every `onTheme` listener.
 */
export const BRIDGE_SCRIPT = `(function () {
  var boot = ${BOOT_PLACEHOLDER};
  var nonce = boot.nonce;
  var next = 0;
  var pending = {};
  var themeListeners = [];
  function call(c) {
    return new Promise(function (resolve, reject) {
      var id = ++next;
      pending[id] = { resolve: resolve, reject: reject };
      parent.postMessage({ sennit: nonce, id: id, call: c }, '*');
    });
  }
  function encode(content) {
    if (typeof content === 'string') return content;
    var bytes = content instanceof ArrayBuffer ? new Uint8Array(content) : content;
    if (!(bytes instanceof Uint8Array)) throw new TypeError('content must be a string, Uint8Array or ArrayBuffer');
    var binary = '';
    for (var i = 0; i < bytes.length; i += 32768) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
    }
    return { base64: btoa(binary) };
  }
  var sennit = {
    files: {
      read: function (path) { return call({ op: 'files.read', path: path }); },
      list: function (path) { return call({ op: 'files.list', path: path }); },
      write: function (path, content) {
        var c;
        try { c = encode(content); } catch (err) { return Promise.reject(err); }
        return call({ op: 'files.write', path: path, content: c });
      },
      remove: function (path) { return call({ op: 'files.remove', path: path }); }
    },
    run: function (name) { return call({ op: 'run', command: name }); },
    data: {
      get: function (key) { return call({ op: 'data.get', key: key }); },
      set: function (key, value) { return call({ op: 'data.set', key: key, value: value }); }
    },
    theme: boot.theme,
    context: Object.freeze(boot.context),
    onTheme: function (cb) {
      themeListeners.push(cb);
      return function () { themeListeners = themeListeners.filter(function (l) { return l !== cb; }); };
    }
  };
  window.addEventListener('message', function (e) {
    if (e.source !== parent) return;
    var m = e.data;
    if (!m || typeof m !== 'object' || m.sennit !== nonce) return;
    if (typeof m.id === 'number') {
      var p = pending[m.id];
      if (!p) return;
      delete pending[m.id];
      if ('error' in m) p.reject(new Error(String(m.error)));
      else p.resolve(m.result);
    } else if (m.theme && typeof m.theme === 'object') {
      sennit.theme = m.theme;
      themeListeners.slice().forEach(function (cb) {
        try { cb(m.theme); } catch (err) { setTimeout(function () { throw err; }); }
      });
    }
  });
  Object.defineProperty(window, 'sennit', { value: sennit, enumerable: true });
})();`
