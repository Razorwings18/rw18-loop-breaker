import { Plugin } from "@opencode/plugin"
import { LoopBreaker, type LoopUnitEntry } from "./rpc"

interface Options {
  repeatCount?: number
  maxUnit?: number
  historySize?: number
  auto?: boolean
}

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value
  if (Array.isArray(value)) return value.map((v) => canonicalize(v))
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    out[key] = canonicalize((value as Record<string, unknown>)[key])
  }
  return out
}

export function signatureOf(tool: string, input: unknown): string {
  return JSON.stringify({ tool, input: canonicalize(input) })
}

function unitOf(history: string[], k: number): string | null {
  if (history.length < k) return null
  const tail = history.slice(-k)
  return tail.join("\u0001")
}

// Rotate a block to its lexicographically smallest rotation so a repeating pattern
// reports the same unit regardless of where in the cycle detection fires (e.g. ABAB
// -> "A\u0001B" no matter the phase). Used for dedupe only; repeat counting uses the raw block.
function canonicalUnit(block: string[]): string {
  const parts = block.slice()
  let best = parts.join("\u0001")
  for (let r = 1; r < parts.length; r++) {
    const rot = parts.slice(r).concat(parts.slice(0, r)).join("\u0001")
    if (rot < best) best = rot
  }
  return best
}

function repeatsInSuffix(history: string[], unitSig: string, k: number): number {
  let count = 0
  let i = history.length
  while (i >= k) {
    const block = history.slice(i - k, i).join("\u0001")
    if (block !== unitSig) break
    count++
    i -= k
  }
  return count
}

export default Plugin.define({
  id: "rw18-loop-breaker",
  async setup(ctx) {
    const options = (ctx.options ?? {}) as Options
    const repeatCount = typeof options.repeatCount === "number" && options.repeatCount >= 2 ? options.repeatCount : 3
    const maxUnit = typeof options.maxUnit === "number" && options.maxUnit >= 1 ? options.maxUnit : 8
    const historySize = typeof options.historySize === "number" && options.historySize >= 3 * maxUnit ? options.historySize : 64
    // Auto mode (default): break the loop immediately without prompting the user.
    const auto = typeof options.auto === "boolean" ? options.auto : true

    const history = new Map<string, string[]>()
    const lastNotified = new Map<string, string>()

    const doBreakLoop = async (sessionID: string, agent: string) => {

        // Detect whether this is a subagent session and find its calling agent.
        let isSubagent = false
        let parentID: string | undefined
        try {
          const info = (await ctx.session.get({ sessionID })) as { parentID?: string } | undefined
          isSubagent = !!info?.parentID
          parentID = info?.parentID ?? undefined
        } catch (error) {
          console.warn(`rw18-loop-breaker: failed to inspect session ${sessionID}`, error)
        }

        // Queue the manual compaction, then interrupt with resume so the
        // queued compaction actually runs (interrupt without resume leaves
        // it parked in the inbox and never fires).
        try {
          await ctx.session.compact({ sessionID })
        } catch (error) {
          console.warn(`rw18-loop-breaker: compaction failed for session ${sessionID}`, error)
        }
        try {
          await ctx.session.interrupt({ sessionID, resume: true })
        } catch (error) {
          console.warn(`rw18-loop-breaker: interrupt failed for session ${sessionID}`, error)
        }

        await Promise.race([
          ctx.session.wait({ sessionID }).catch(() => {}),
          new Promise<void>((resolve) => setTimeout(resolve, 30_000)),
        ])

        try {
          if (isSubagent && parentID) {
            // The subagent is cancelled by the interrupt and cannot emit a
            // specific final assistant message via the public API. Instead
            // deliver the marker to the calling agent's session, which is
            // what the calling agent reads back.
            await ctx.session.synthetic({
              sessionID: parentID,
              text: "tool_loop_detected",
            })
          } else {
            await ctx.session.synthetic({
              sessionID,
              text: "You have been interrupted. Proceed with your tasks to accomplish your objectives.",
            })
          }
        } catch (error) {
          console.warn(`rw18-loop-breaker: interrupt message failed for session ${sessionID}`, error)
        }

        // Reset detection state for this agent so a fresh loop starting after the
        // break is detected again instead of being suppressed by lastNotified.
        const resetKey = sessionID + '::' + agent
        history.delete(resetKey)
        lastNotified.delete(resetKey)

    }

    const registration = await ctx.rpc.register(LoopBreaker, {
      breakLoop: async (input) => {
        const { sessionID, agent } = input as { sessionID: string; agent: string }
        await doBreakLoop(sessionID, agent)
        return { ok: true }
      },
    })

    // Detect in execute.before (not execute.after): the host awaits execute.before inline
    // before each tool call runs, so detection happens synchronously with actual calls and
    // fast Read loops surface immediately instead of lagging several calls behind.
    await ctx.tool.hook("execute.before", (event) => {
      try {
      const key = `${event.sessionID}::${event.agent}`
      const sig = signatureOf(event.tool, event.input)
      let list = history.get(key)
      if (!list) {
        list = []
        history.set(key, list)
      }
      list.push(sig)
      if (list.length > historySize) list.splice(0, list.length - historySize)

      // Ascending: report the smallest pattern length that already has at least
      // repeatCount repetitions in the suffix. This keeps one emission per loop and
      // makes the reported unit minimal.
      for (let k = 1; k <= Math.min(maxUnit, list.length); k++) {
        const unit = unitOf(list, k)
        if (unit === null) continue
        const repeats = repeatsInSuffix(list, unit, k)
        if (repeats < repeatCount) continue

        const notifyKey = `${key}::${canonicalUnit(list.slice(-k))}`
        if (lastNotified.get(key) === notifyKey) continue
        lastNotified.set(key, notifyKey)

        const unitEntries: LoopUnitEntry[] = list.slice(-k).map((blockSig, i) => {
          try {
            const parsed = JSON.parse(blockSig) as { tool: string; input: unknown }
            return { tool: parsed.tool, input: parsed.input }
          } catch {
            void i
            return { tool: "unknown", input: undefined }
          }
        })

        if (auto) {
          // Auto mode (default): break the loop immediately without prompting the user.
          void doBreakLoop(event.sessionID, event.agent).catch((error) => console.warn("rw18-loop-breaker: auto breakLoop failed", error))
        } else {
          void registration.events
            .emit("loopDetected", { sessionID: event.sessionID, agent: event.agent, repeats, unit: unitEntries })
            .catch((error) => console.warn("rw18-loop-breaker: failed to emit loopDetected", error))
        }
        break
      }
      } catch (error) {
        console.warn("rw18-loop-breaker: detection failed for session " + event.sessionID, error)
      }
    })

    return () => {
      void registration.dispose()
    }
  },
})
