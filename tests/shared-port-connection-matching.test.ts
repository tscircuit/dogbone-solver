import { expect, test } from "bun:test"
import { DogboneAutorouter } from "lib"
import { smallGrid } from "./fixtures/small-grid"

test("preserves per-connection trace ownership when MST connections share a BGA port", () => {
  const grid = smallGrid()
  grid.input.bounds = { minX: -2, maxX: 7, minY: -2, maxY: 5 }
  const secondComponentPads = grid.input.obstacles.map((pad, index) => ({
    ...pad,
    center: { x: pad.center.x + 4, y: pad.center.y },
    componentId: "U2",
    obstacleId: `u2_pad_${index}`,
    connectedTo: [`u2_port_${index}`],
  }))
  grid.input.obstacles.push(...secondComponentPads)
  grid.input.connections = [
    {
      name: "net_u2_to_u1",
      source_trace_id: "source_trace_u2_u1",
      pointsToConnect: [
        {
          x: 4,
          y: 0,
          layer: "top",
          pcb_port_id: "u2_port_0",
          pointId: "u2_port_0",
        },
        {
          x: 0,
          y: 0,
          layer: "top",
          pcb_port_id: "port_0",
          pointId: "port_0",
        },
      ],
    },
    {
      name: "net_u1_to_dest",
      source_trace_id: "source_trace_u1_dest",
      pointsToConnect: [
        {
          x: 0,
          y: 0,
          layer: "top",
          pcb_port_id: "port_0",
          pointId: "port_0",
        },
        {
          x: 2.5,
          y: 2.5,
          layer: "inner2",
          pointId: "dest_handoff",
        },
      ],
    },
  ]

  const router = new DogboneAutorouter(grid)
  const traces = router.solveSync()

  expect(traces.map((trace) => trace.connection_name)).toEqual([
    "net_u2_to_u1",
    "net_u1_to_dest",
  ])
  expect(traces.map((trace) => trace.source_trace_id)).toEqual([
    "source_trace_u2_u1",
    "source_trace_u1_dest",
  ])

  const outputSrj = router.getOutputSimpleRouteJson()
  expect(outputSrj.connections[0]?.pointsToConnect[0]?.layer).toBe("inner2")
  expect(outputSrj.connections[1]?.pointsToConnect[0]?.layer).toBe("inner2")
  expect(outputSrj.connections[1]?.pointsToConnect[0]?.pointId).toBe(
    "dogbone_port_0_exit",
  )
})
