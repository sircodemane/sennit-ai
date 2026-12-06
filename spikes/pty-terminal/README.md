# PTY spike (throwaway)

Question: does a real `claude` CLI session run well in a browser terminal on Windows?

```
cd spikes/pty-terminal
npm install
node server.mjs
```

Open http://127.0.0.1:4870, type a working folder, click **New claude session**.

Stack: `@lydell/node-pty` (prebuilt ConPTY binaries, no compiler needed), `ws`, `@xterm/xterm` + fit addon. Bound to 127.0.0.1 only. Scrollback is replayed on reconnect, so reloading the page keeps the session.

Not kept: nothing here is production code. Lessons go back into the design.
