import { expect, test } from "bun:test"
import { DogboneAutorouter, type SimpleRouteJson } from "../lib"
import { smallGrid } from "./fixtures/small-grid"

test("getOutputSimpleRouteJson preserves prior-phase input.traces and clears relocated terminalVia", () => {
  const { fanoutRoutingLayers, input: base } = smallGrid()
  const priorTrace: NonNullable<SimpleRouteJson["traces"]>[number] = {
    type: "pcb_trace",
    pcb_trace_id: "prior_phase_trace_1",
    connection_name: "prior_net",
    route: [
      { route_type: "wire", x: -1.8, y: -1.8, width: 0.1, layer: "inner2" },
      { route_type: "wire", x: -1.8, y: 2.8, width: 0.1, layer: "inner2" },
    ],
  }
  const input: SimpleRouteJson = {
    ...base,
    traces: [priorTrace],
    connections: base.connections.map((conn, idx) =>
      idx === 0
        ? {
            ...conn,
            pointsToConnect: conn.pointsToConnect.map((pt, ptIdx) =>
              ptIdx === 0
                ? {
                    ...pt,
                    terminalVia: { toLayer: "inner2", viaDiameter: 0.3 },
                  }
                : pt,
            ),
          }
        : conn,
    ),
  }

  const router = new DogboneAutorouter({ fanoutRoutingLayers, input })
  const solvedTraces = router.solveSync()
  const output = router.getOutputSimpleRouteJson()

  expect(
    output.traces?.find((t) => t.pcb_trace_id === "prior_phase_trace_1"),
  ).toEqual(priorTrace)
  expect(output.traces?.length).toBe(1 + solvedTraces.length)

  const relocatedPoint = output.connections[0]?.pointsToConnect[0]
  expect(relocatedPoint?.layer).toBe("inner2")
  expect(relocatedPoint?.terminalVia).toBeUndefined()
})
