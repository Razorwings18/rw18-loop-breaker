import { Rpc } from "@opencode/plugin/rpc"

export interface LoopUnitEntry {
  tool: string
  input: unknown
}

export const LoopBreaker = Rpc.define({
  id: "rw18-loop-breaker",
  methods: {
    breakLoop: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          agent: { type: "string" },
        },
        required: ["sessionID", "agent"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { ok: { type: "boolean" } },
        required: ["ok"],
        additionalProperties: false,
      },
    },
  },
  events: {
    loopDetected: {
      schema: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          agent: { type: "string" },
          repeats: { type: "number" },
          unit: {
            type: "array",
            items: {
              type: "object",
              properties: {
                tool: { type: "string" },
                input: {},
              },
              required: ["tool"],
              additionalProperties: true,
            },
          },
        },
        required: ["sessionID", "agent", "repeats", "unit"],
        additionalProperties: false,
      },
    },
  },
})
