# rw18-loop-breaker

**Tired of waking up to your agent stuck in a loop instead of a finished project? Not anymore!**

Short description: `rw18-loop-breaker` is an OpenCode v2 Desktop App plugin (OpenCode v2 only) that detects exact tool-call repetition loops and breaks them — automatically by default, or after a user confirmation when `auto: false`.

## How it works

1. The server part subscribes to `execute.before` tool hooks for every agent and subagent (`sessionID` + `agent`).
2. For each call, a canonical signature is recorded: the tool name plus its arguments (object keys sorted recursively, arrays kept in order).
3. After each call, the plugin checks the trailing suffix of recent calls for a repeating **pattern** of length `k` (1..`maxUnit`). A pattern counts as a loop when it repeats at least `repeatCount` (default 3) times in immediate succession. A unique call in the middle breaks the count and the cycle restarts from that point.
4. When a loop is detected (and a new one has not been reported for the same suffix yet):
   - In auto mode (default, `auto: true`), the server breaks the loop immediately without prompting the user.
   - Otherwise, the server emits a `loopDetected` RPC event and the GUI part shows a dialog asking whether to break the loop with a **Break tool calling loop** button. If the dialog cannot open (or is dismissed), a persistent toast with a **Break loop** action is shown instead.
5. On confirmation (or immediately in auto mode), the server queues `ctx.session.compact({ sessionID })` for the offending session, then interrupts it with `ctx.session.interrupt({ sessionID, resume: true })`. Interrupting with `resume: true` stops the looping turn and runs the queued manual compaction immediately (an un-resumed interrupt leaves the compaction parked in the inbox and never fires). The server waits for the session to become idle (up to 30s), then delivers the final message:
   - Main/foreground sessions: the synthetic message:
     > You have been interrupted. Proceed with your tasks to accomplish your objectives.
   - Subagent sessions: the subagent is cancelled by the interrupt and cannot emit a specific final assistant message via the public API, so the server instead sends the marker `tool_loop_detected` into the calling agent's (parent) session. Tell the calling agent (in its initial prompt) that when it receives that marker from a subagent, to re-run the same session and have it continue its work.

## Installation

Requires **OpenCode v2 Desktop App** (v2 only — this plugin targets the OpenCode v2 plugin system and does not work on older releases).

1. Clone this repository:
   ```bash
   git clone <your-repo-url> anti-tool-repeat
   ```
2. Add the plugin to your global `opencode.json(c)` (see Configuration below), then restart OpenCode Desktop. The server entry loads automatically from the directory and the GUI bundle is committed in `plugins/loop-breaker/dist/` - no build step or dependency install is required.
3. Verify it is loaded by starting a session and watching for `rw18-loop-breaker: ...` warnings in the console — absence of errors means the plugin registered cleanly.

> Note: plugins load from TS source at startup and do not hot-reload. After any change to `src/index.ts` or `src/rpc.ts`, restart OpenCode Desktop. After any change to `src/gui.tsx` or `src/rpc.ts`, also rebuild the GUI bundle (the RPC id is embedded in the compiled JS).

## Configuration

Add an entry under `plugins` in your global `opencode.json(c)` (typically `C:\Users\<you>\.config\opencode\opencode.jsonc` on Windows):

```jsonc
{
  "plugins": [
    {
      "package": "E:/Developments/Other Projects/anti-tool-repeat/plugins/loop-breaker",
      "options": {
        "repeatCount": 3,   // default; minimum 2 — how many times the pattern must repeat to count as a loop
        "maxUnit": 8,       // default; max pattern length in tool calls (1..8 recommended)
        "historySize": 64,  // default; per-agent call history retained (>= 3 * maxUnit)
        "auto": true        // default; true = break immediately without prompting (false = show confirm dialog)
      }
    }
  ]
}
```

Important JSONC notes:
- Options are passed as an `options` object on the plugin entry — not at the top level.
- A comma is required between properties inside `options`. A trailing comma after the last property is fine in JSONC, but a missing comma after a value breaks the whole file and OpenCode will ignore it silently.
- Since `auto` defaults to `true`, you can omit it when you want auto mode; only set `"auto": false` to get the confirm dialog.
- Changing any option requires a restart of OpenCode Desktop.

## Usage

1. Start (or resume) an agent session that is prone to repeating tool calls.
2. When the same pattern repeats at least `repeatCount` times in immediate succession:
   - **Auto mode (default):** the loop is broken immediately — compaction runs, the turn is interrupted and resumed, and the agent receives the synthetic interrupt message (main sessions) or the `tool_loop_detected` marker (subagent sessions). No prompt appears.
   - **Manual mode (`auto: false`):** a dialog titled "Tool calling loop detected" appears with a **Break tool calling loop** button. Confirm to break the loop; cancel/dismiss to keep going. If the dialog cannot open, a persistent toast with a **Break loop** action is shown instead.
3. In manual mode, one notification per unique pattern suffix per session+agent — a changed pattern re-triggers the dialog.
4. For subagents: after the interrupt, the server sends `tool_loop_detected` into the parent session. Tell your agent (in its initial prompt) that when it receives that marker from a subagent, it should re-run the same session and have it continue its work.

## Build

Optional - development only. The GUI bundle ships prebuilt in `plugins/loop-breaker/dist/` and is committed to this repository, so visitors never need Node/npm or Bun. To rebuild after changing the GUI code (`src/gui.tsx` or `src/rpc.ts`):

```bash
cd plugins/loop-breaker
npm install
npm run build   # or: bunx vite build
```

## Notes / limitations

- Detection is per `(sessionID, agent)` and is in-memory only; it resets on restart.
- The GUI bundle is committed in `plugins/loop-breaker/dist/` - do not delete it, otherwise the dialog will not appear. Rebuild only when changing the GUI code (requires Node/npm or Bun).
- Compaction may already be running or already delivered by the agent; the interrupt message is sent after `session.wait` (or a 30s timeout) regardless.
- A loop notification is emitted at most once per unique pattern suffix per session+agent; a changed pattern re-triggers the dialog.
