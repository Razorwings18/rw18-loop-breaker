# loop-breaker

An OpenCode v2 Desktop App plugin that detects exact tool-call repetition loops
and breaks them (automatically by default, or after a user confirmation when `auto: false`).

## How it works

1. The server part subscribes to `execute.before` tool hooks for every agent and
   subagent (`sessionID` + `agent`).
2. For each call, a canonical signature is recorded: the tool name plus its
   arguments (object keys sorted recursively, arrays kept in order).
3. After each call, the plugin checks the trailing suffix of recent calls for a
   repeating **pattern** of length `k` (1..`maxUnit`). A pattern counts as a loop
   when it repeats at least `repeatCount` (default 3) times in immediate
   succession. A unique call in the middle breaks the count and the cycle
   restarts from that point.
4. When a loop is detected (and a new one has not been reported for the same
   suffix yet):
   - In auto mode (default, `auto: true`), the server breaks the loop immediately without prompting the user.
   - Otherwise, the server emits a `loopDetected` RPC event and the GUI part shows a dialog asking whether to break the loop with a **Break tool calling loop** button. If the dialog cannot open (or is dismissed), a persistent toast with a **Break loop** action is shown instead.
5. On confirmation (or immediately in auto mode), the server queues `ctx.session.compact({ sessionID })` for the offending session, then interrupts it with `ctx.session.interrupt({ sessionID, resume: true })`. Interrupting with `resume: true` stops the looping turn and runs the queued manual compaction immediately (an un-resumed interrupt leaves the compaction parked in the inbox and never fires). The server waits for the session to become idle (up to 30s), then delivers the final message:
   - Main/foreground sessions: the interrupt message:
     > You have been interrupted. Proceed with your tasks to accomplish your objectives.
   - Subagent sessions: the subagent is cancelled by the interrupt and cannot emit a specific final assistant message via the public API, so the server instead sends the marker `tool_loop_detected` into the calling agent's (parent) session. The calling agent should be told (in its initial prompt) that when it receives that marker from a subagent, to re-run the same session and have it continue its work.

## Options (`opencode.json(c)`)

```jsonc
{
  "plugins": [
    {
      "package": "./plugins/loop-breaker",
      "options": {
        "repeatCount": 3,   // default; minimum 2
        "maxUnit": 8,       // default; max pattern length in tool calls
        "historySize": 64,  // default; per-agent call history retained
        "auto": true,       // default; true = break the loop immediately without prompting (false = show confirm dialog)
      }
    }
  ]
}
```

## Build

Requires Node/npm or Bun (the GUI bundle is prebuilt CommonJS).

```bash
cd plugins/loop-breaker
npm install
npm run build   # or: bunx vite build
```

Add the plugin to your global `opencode.json(c)` as above, then restart OpenCode
Desktop. The server entry loads automatically from the directory; rebuild the GUI
bundle after changing the GUI code (`vite build --watch`).

## Notes / limitations

- The GUI bundle cannot be committed without a toolchain in this environment;
  run `vite build` once you have Node or Bun available.
- Detection is per `(sessionID, agent)` and is in-memory only; it resets on
  restart.
- A loop notification is emitted at most once per unique pattern suffix per
  session+agent; a changed pattern re-triggers the dialog.
- Compaction may already be running or already delivered by the agent; the
  interrupt message is sent after `session.wait` (or a 30s timeout) regardless.
