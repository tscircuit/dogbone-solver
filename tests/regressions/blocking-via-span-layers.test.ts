import { expect, test } from "bun:test"
import { DogboneAutorouter } from "../../lib/index"
import type { SimpleRouteJson, SimplifiedPcbTrace } from "../../lib/types"

function distancePointToSegment(
  point: { x: number; y: number },
  start: { x: number; y: number },
  end: { x: number; y: number },
) {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const lenSq = dx * dx + dy * dy
  if (lenSq === 0) return Math.hypot(point.x - start.x, point.y - start.y)
  const t = Math.max(
    0,
    Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lenSq),
  )
  return Math.hypot(point.x - (start.x + t * dx), point.y - (start.y + t * dy))
}

function makeInput(
  sourceLayer: string,
  traces: SimplifiedPcbTrace[] = [],
): SimpleRouteJson {
  return {
    layerCount: 4,
    minTraceWidth: 0.1,
    minViaPadDiameter: 0.3,
    minViaHoleDiameter: 0.15,
    minTraceToPadEdgeClearance: 0.1,
    minViaEdgeToPadEdgeClearance: 0.1,
    minViaHoleEdgeToViaHoleEdgeClearance: 0.15,
    minBoardEdgeClearance: 0.1,
    bounds: { minX: -5, maxX: 5, minY: -5, maxY: 5 },
    obstacles: [
      [0, 0],
      [1.6, 0],
      [0, 1.6],
      [1.6, 1.6],
    ].map(([x, y], i) => ({
      type: "rect",
      shape: "circle",
      center: { x: x!, y: y! },
      width: 0.4,
      height: 0.4,
      layers: [sourceLayer],
      componentId: "cpu",
      connectedTo: [i === 0 ? "signal" : "unused"],
    })),
    connections: [
      {
        name: "signal",
        source_trace_id: "source_signal",
        pointsToConnect: [
          { x: 0, y: 0, layer: sourceLayer, pcb_port_id: "cpu_pad" },
        ],
      },
    ],
    traces,
    buses: [],
    differentialPairs: [],
  }
}

function solve(sourceLayer: string, traces: SimplifiedPcbTrace[] = []) {
  const router = new DogboneAutorouter({
    input: makeInput(sourceLayer, traces),
    fanoutRoutingLayers: [sourceLayer === "bottom" ? "top" : "bottom"],
  })
  const output = router.solveSync()
  expect(output).toHaveLength(1)
  const via = output[0]!.route.find((p) => p.route_type === "via")
  if (!via || via.route_type !== "via") {
    throw new Error("Expected a via in dogbone trace")
  }
  return via
}

test("foreign via with empty layers array still blocks dogbone segment via from_layer..to_layer", () => {
  const unblockedVia = solve("top")
  const blockerCenter = { x: unblockedVia.x / 2, y: unblockedVia.y / 2 }
  const blockerDiameter = 0.25

  const foreignTrace: SimplifiedPcbTrace = {
    type: "pcb_trace",
    pcb_trace_id: "foreign_empty_layers_via",
    connection_name: "foreign",
    route: [
      {
        route_type: "via",
        x: blockerCenter.x,
        y: blockerCenter.y,
        from_layer: "top",
        to_layer: "bottom",
        layers: [],
        via_diameter: blockerDiameter,
      },
    ],
  }

  const routedVia = solve("top", [foreignTrace])
  const minClearance = (0.1 + blockerDiameter) / 2 + 0.1
  const segDist = distancePointToSegment(
    blockerCenter,
    { x: 0, y: 0 },
    routedVia,
  )
  expect(segDist).toBeGreaterThanOrEqual(minClearance - 1e-6)
})

test("foreign via with endpoint-only layers blocks intermediate inner layers along its drilled barrel", () => {
  const unblockedVia = solve("inner1")
  const blockerCenter = { x: unblockedVia.x / 2, y: unblockedVia.y / 2 }
  const blockerDiameter = 0.25

  const foreignTrace: SimplifiedPcbTrace = {
    type: "pcb_trace",
    pcb_trace_id: "foreign_endpoint_layers_via",
    connection_name: "foreign",
    route: [
      {
        route_type: "via",
        x: blockerCenter.x,
        y: blockerCenter.y,
        from_layer: "top",
        to_layer: "bottom",
        layers: ["bottom", "top"],
        via_diameter: blockerDiameter,
      },
    ],
  }

  const routedVia = solve("inner1", [foreignTrace])
  const minClearance = (0.1 + blockerDiameter) / 2 + 0.1
  const segDist = distancePointToSegment(
    blockerCenter,
    { x: 0, y: 0 },
    routedVia,
  )
  expect(segDist).toBeGreaterThanOrEqual(minClearance - 1e-6)
})

test("foreign buried via does not block dogbone segment on an unspanned outer layer", () => {
  const unblockedVia = solve("top")
  const blockerCenter = { x: unblockedVia.x / 2, y: unblockedVia.y / 2 }
  const blockerDiameter = 0.25

  const buriedTrace: SimplifiedPcbTrace = {
    type: "pcb_trace",
    pcb_trace_id: "foreign_buried_via",
    connection_name: "foreign",
    route: [
      {
        route_type: "via",
        x: blockerCenter.x,
        y: blockerCenter.y,
        from_layer: "inner2",
        to_layer: "bottom",
        layers: ["inner2", "bottom"],
        via_diameter: blockerDiameter,
      },
    ],
  }

  const routedVia = solve("top", [buriedTrace])
  expect(routedVia.x).toBeCloseTo(unblockedVia.x, 6)
  expect(routedVia.y).toBeCloseTo(unblockedVia.y, 6)
})
