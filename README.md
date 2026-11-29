# rw18-loop-breaker

**Tired of waking up to your agent stuck in a loop instead of a finished project? Not anymore!**

Short description: `rw18-loop-breaker` is an OpenCode v2 Desktop App plugin (OpenCode v2 only) that detects exact tool-call repetition loops and breaks them — automatically by default, or after a user confirmation when `auto: false`.

## How it works

In short, this plugin watches the tool calls your agents make and intervenes when they get stuck repeating the same ones:

- It monitors each agent and subagent individually, tracking their recent tool calls separately.
- When the same pattern of tool calls repeats at least `repeatCount` times in a row (default 3), it counts as a loop.
- Once a loop is detected, the plugin either breaks it **automatically** (the default) or presents you with a dialog asking whether to break it (when `auto: false`).
- "Breaking the loop" means: the context is compacted and the agent/subagent is told to continue its work — so it starts fresh instead of repeating the same calls forever.
- For main sessions, the agent receives a synthetic message: *"You have been interrupted. Proceed with your tasks to accomplish your objectives."*
- For subagent sessions, the subagent is cancelled by the interrupt and cannot emit that message itself, so the plugin sends a marker `tool_loop_detected` into the calling agent's (parent) session instead. Tell your calling agent (in its initial prompt) that when it receives this marker from a subagent, it should re-run the exact same subagent session and have it continue its work — any subagent relinquishes control to the calling agent when the loop break kicks in.

## Installation

Requires **OpenCode v2 Desktop App** (v2 only — this plugin targets the OpenCode v2 plugin system and does not work on older releases).

1. Clone this repository:
   ```bash
   git clone https://github.com/Razorwings18/rw18-loop-breaker rw18-loop-breaker
   ```
2. Add the plugin to your global `opencode.json(c)` (see Configuration below), then restart OpenCode Desktop. The GUI bundle is committed in `plugins/loop-breaker/dist/` — no build step or dependency install is required.
3. Verify it is loaded by telling an agent to call the exact same simple tool 40 times and watch for the agent to start compacting after a few tool calls.

## Configuration

Add an entry under `plugins` in your global `opencode.json(c)` (typically `C:\Users\<you>\.config\opencode\opencode.jsonc` on Windows):

```jsonc
{
  "plugins": [
    {
      "package": "C:/path/to/rw18-loop-breaker/plugins/loop-breaker",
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
- Changing any option requires a restart of OpenCode Desktop.

## Usage

1. Start (or resume) an agent session that is prone to repeating tool calls.
2. When the same pattern repeats at least `repeatCount` times in immediate succession:
   - **Auto mode (default):** the loop is broken immediately — compaction runs, the turn is interrupted and resumed, and the agent receives the synthetic interrupt message (main sessions) or the `tool_loop_detected` marker (subagent sessions). No prompt appears.
   - **Manual mode (`auto: false`):** a dialog titled "Tool calling loop detected" appears with a **Break tool calling loop** button. Confirm to break the loop; cancel/dismiss to keep going. If the dialog cannot open, a persistent toast with a **Break loop** action is shown instead.
3. In manual mode, one notification per unique pattern suffix per session+agent — a changed pattern re-triggers the dialog.
4. For subagents: after the interrupt, the server sends `tool_loop_detected` into the parent session. Tell your agent (in its initial prompt) that when it receives that marker from a subagent, it should re-run the same session and have it continue its work.

## Build

Optional — development only. The GUI bundle ships prebuilt in `plugins/loop-breaker/dist/` and is committed to this repository, so visitors never need Node/npm or Bun. To rebuild after changing the GUI code (`src/gui.tsx` or `src/rpc.ts`):

```bash
cd plugins/loop-breaker
npm install
npm run build   # or: bunx vite build
```

## Notes / limitations

- Detection is per `(sessionID, agent)` and is in-memory only; it resets on restart.
