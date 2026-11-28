import { Plugin } from "@opencode/plugin"
import { LoopBreaker, type LoopUnitEntry } from "./rpc"

interface Options {
  repeatCount?: number
  maxUnit?: number
  historySize?: number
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
  id: "loop-breaker",
  async setup(ctx) {
    const options = (ctx.options ?? {}) as Options
    const repeatCount = typeof options.repeatCount === "number" && options.repeatCount >= 2 ? options.repeatCount : 3
    const maxUnit = typeof options.maxUnit === "number" && options.maxUnit >= 1 ? options.maxUnit : 8
    const historySize = typeof options.historySize === "number" && options.historySize >= 3 * maxUnit ? options.historySize : 64

    const history = new Map<string, string[]>()
    const lastNotified = new Map<string, string>()

    const registration = await ctx.rpc.register(LoopBreaker, {
      breakLoop: async (input) => {
        const { sessionID, agent } = input as { sessionID: string; agent: string }

        // Detect whether this is a subagent session and find its calling agent.
        let isSubagent = false
        let parentID: string | undefined
        try {
          const info = (await ctx.session.get({ sessionID })) as { parentID?: string } | undefined
          isSubagent = !!info?.parentID
          parentID = info?.parentID ?? undefined
        } catch (error) {
          console.warn(`loop-breaker: failed to inspect session ${sessionID}`, error)
        }

        // Queue the manual compaction, then interrupt with resume so the
        // queued compaction actually runs (interrupt without resume leaves
        // it parked in the inbox and never fires).
        try {
          await ctx.session.compact({ sessionID })
        } catch (error) {
          console.warn(`loop-breaker: compaction failed for session ${sessionID}`, error)
        }
        try {
          await ctx.session.interrupt({ sessionID, resume: true })
        } catch (error) {
          console.warn(`loop-breaker: interrupt failed for session ${sessionID}`, error)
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
          console.warn(`loop-breaker: interrupt message failed for session ${sessionID}`, error)
        }

        return { ok: true }
      },
    })

    await ctx.tool.hook("execute.after", (event) => {
      const key = `${event.sessionID}::${event.agent}`
      const sig = signatureOf(event.tool, event.input)
      let list = history.get(key)
      if (!list) {
        list = []
        history.set(key, list)
      }
      list.push(sig)
      if (list.length > historySize) list.splice(0, list.length - historySize)

      for (let k = Math.min(maxUnit, list.length); k >= 1; k--) {
        const unit = unitOf(list, k)
        if (unit === null) continue
        const repeats = repeatsInSuffix(list, unit, k)
        if (repeats < repeatCount) continue

        const notifyKey = `${key}::${unit}`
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

        void registration.events
          .emit("loopDetected", { sessionID: event.sessionID, agent: event.agent, repeats, unit: unitEntries })
          .catch((error) => console.warn("loop-breaker: failed to emit loopDetected", error))
        break
      }
    })

    return () => {
      void registration.dispose()
    }
  },
})
