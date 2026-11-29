import { Plugin } from "@opencode/plugin/gui"
import { LoopBreaker } from "./rpc"

interface LoopEvent {
  data: {
    sessionID: string
    agent: string
    repeats: number
    unit: { tool: string; input?: unknown }[]
  }
}

export default Plugin.define({
  i18n: {
    en: {
      "dialog.title": "Tool calling loop detected",
      "dialog.description": "The agent \"{{agent}}\" in this session has repeated the same pattern of tool calls {{repeats}} times in a row. Break the loop?",
      "dialog.confirm": "Break tool calling loop",
      "dialog.cancel": "Keep going",
      "toast.title": "Tool calling loop detected",
      "toast.action": "Break loop",
    },
  },
  setup(ctx) {
    let unsubscribe: (() => void) | undefined
    let retryTimer: ReturnType<typeof setInterval> | undefined
    const pendingAgents = new Set<string>()

    const subscribe = () => {
      try {
        const rpc = ctx.client.rpc(LoopBreaker)
        unsubscribe = rpc.events.on("loopDetected", (event: LoopEvent) => {
          void handleLoop(ctx, event)
        })
        if (retryTimer) {
          clearInterval(retryTimer)
          retryTimer = undefined
        }
      } catch {
        // Server unreachable; retry periodically.
        if (!retryTimer) retryTimer = setInterval(() => subscribe(), 5000)
      }
    }

    const handleLoop = async (ctx: any, event: LoopEvent) => {
      const sessionID = event.data?.sessionID
      const agent = event.data?.agent ?? "unknown"
      const repeats = event.data?.repeats ?? 0
      if (!sessionID) return
      const key = sessionID + '|' + agent
      if (pendingAgents.has(key)) return
      pendingAgents.add(key)

      try {
        const ok = await ctx.dialogs.confirm({
          title: ctx.t("dialog.title"),
          description: ctx.t("dialog.description", { agent, repeats }),
          confirm: ctx.t("dialog.confirm"),
          cancel: ctx.t("dialog.cancel"),
        })
        if (!ok) { pendingAgents.delete(key); return }
        try { await ctx.client.rpc(LoopBreaker).breakLoop({ sessionID, agent }) } finally { pendingAgents.delete(key) }
      } catch (error) {
        console.warn("rw18-loop-breaker: dialog failed, showing toast fallback", error)
        try {
          ctx.toast.show({
            title: ctx.t("toast.title"),
            description: `${agent} repeated the same pattern ${repeats} times.`,
            persistent: true,
            actions: [
              {
                label: ctx.t("toast.action"),
                run: () => {
                  pendingAgents.delete(key)
                  void ctx.client.rpc(LoopBreaker).breakLoop({ sessionID, agent })
                },
              },
            ],
          })
        } catch (toastError) {
          console.warn("rw18-loop-breaker: toast fallback failed", toastError)
        }
      }
    }

    subscribe()

    return () => {
      unsubscribe?.()
      if (retryTimer) clearInterval(retryTimer)
    }
  },
})
