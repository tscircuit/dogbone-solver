import { validateRoutedCopperDrc } from "@tscircuit/fanout-solver"
import { expect, test } from "bun:test"
import { DogboneFanoutSolver, type DogboneFanoutSolverInput } from "lib"
import type { Obstacle } from "../lib/types"
import { snapshot } from "./fixtures/snapshot"

function createQfn64Input(options?: {
  connectedPinCount?: number
  includeThermalPad?: boolean
  includeCrystalAndPassive?: boolean
}): DogboneFanoutSolverInput {
  const connectedPinCount = options?.connectedPinCount ?? 57
  const includeThermalPad = options?.includeThermalPad ?? true
  const includeCrystalAndPassive = options?.includeCrystalAndPassive ?? false

  const coords = Array.from(
    { length: 16 },
    (_, i) => Math.round((-3 + i * 0.4) * 1e6) / 1e6,
  )
  const perimeterPads: {
    x: number
    y: number
    width: number
    height: number
  }[] = [
    // Left side: pins 1..16 (top to bottom)
    ...[...coords].reverse().map((y) => ({
      x: -3.4625,
      y,
      width: 0.875,
      height: 0.25,
    })),
    // Bottom side: pins 17..32 (left to right)
    ...coords.map((x) => ({
      x,
      y: -3.4625,
      width: 0.25,
      height: 0.875,
    })),
    // Right side: pins 33..48 (bottom to top)
    ...coords.map((y) => ({
      x: 3.4625,
      y,
      width: 0.875,
      height: 0.25,
    })),
    // Top side: pins 49..64 (right to left)
    ...[...coords].reverse().map((x) => ({
      x,
      y: 3.4625,
      width: 0.25,
      height: 0.875,
    })),
  ]

  const obstacles: Obstacle[] = perimeterPads.map((pad, idx) => ({
    type: "rect",
    center: { x: pad.x, y: pad.y },
    width: pad.width,
    height: pad.height,
    layers: ["top"],
    componentId: "U1",
    obstacleId: `u1_pad_${idx + 1}`,
    connectedTo: [`u1_port_${idx + 1}`],
  }))

  if (includeThermalPad) {
    obstacles.push({
      type: "rect",
      center: { x: 0, y: 0 },
      width: 3.2,
      height: 3.2,
      layers: ["top"],
      componentId: "U1",
      obstacleId: "u1_ep",
      connectedTo: ["u1_ep_gnd"],
    })
  }

  // Spread 7 power/ground pins across the 4 sides when testing 57/64 signal pins (RP2040-style)
  const skippedPins =
    connectedPinCount === 57
      ? new Set([10, 22, 23, 33, 44, 49, 50])
      : new Set<number>()

  const connections = perimeterPads
    .map((pad, idx) => ({ pad, pinNumber: idx + 1 }))
    .filter(({ pinNumber }) => !skippedPins.has(pinNumber))
    .slice(0, connectedPinCount)
    .map(({ pad, pinNumber }) => ({
      name: `U1_GPIO_${pinNumber}`,
      source_trace_id: `trace_u1_${pinNumber}`,
      pointsToConnect: [
        {
          x: pad.x,
          y: pad.y,
          layer: "top",
          pcb_port_id: `u1_port_${pinNumber}`,
          pointId: `u1_port_${pinNumber}`,
        },
      ],
    }))

  if (includeCrystalAndPassive) {
    // 1D 4-pin inline crystal row + 1D 2-pin 0402 capacitor outside the escape annulus
    for (let i = 0; i < 4; i++) {
      const cx = -1.5 + i * 1.0
      const cy = -8.5
      obstacles.push({
        type: "rect",
        center: { x: cx, y: cy },
        width: 0.5,
        height: 0.6,
        layers: ["top"],
        componentId: "Y1",
        obstacleId: `y1_pad_${i + 1}`,
        connectedTo: [`y1_port_${i + 1}`],
      })
      if (i === 0 || i === 2) {
        connections.push({
          name: `Y1_XIN_${i + 1}`,
          source_trace_id: `trace_y1_${i + 1}`,
          pointsToConnect: [
            {
              x: cx,
              y: cy,
              layer: "top",
              pcb_port_id: `y1_port_${i + 1}`,
              pointId: `y1_port_${i + 1}`,
            },
          ],
        })
      }
    }

    for (let i = 0; i < 2; i++) {
      const cx = 8.5
      const cy = -0.5 + i * 1.0
      obstacles.push({
        type: "rect",
        center: { x: cx, y: cy },
        width: 0.5,
        height: 0.5,
        layers: ["top"],
        componentId: "C1",
        obstacleId: `c1_pad_${i + 1}`,
        connectedTo: [`c1_port_${i + 1}`],
      })
      connections.push({
        name: `C1_NET_${i + 1}`,
        source_trace_id: `trace_c1_${i + 1}`,
        pointsToConnect: [
          {
            x: cx,
            y: cy,
            layer: "top",
            pcb_port_id: `c1_port_${i + 1}`,
            pointId: `c1_port_${i + 1}`,
          },
        ],
      })
    }
  }

  return {
    fanoutRoutingLayers: ["bottom"],
    input: {
      layerCount: 2,
      minTraceWidth: 0.1,
      minViaPadDiameter: 0.6,
      minViaHoleDiameter: 0.3,
      minTraceToPadEdgeClearance: 0.1,
      minPadEdgeToPadEdgeClearance: 0.1,
      minViaEdgeToPadEdgeClearance: 0.1,
      minViaHoleEdgeToViaHoleEdgeClearance: 0.1,
      minBoardEdgeClearance: 0.1,
      bounds: { minX: -12, maxX: 12, minY: -12, maxY: 12 },
      obstacles,
      connections,
    },
  }
}

test("0.4mm-pitch 64-pin QFN with 57 connected pins + thermal pad escapes locally with 0 DRC issues", async () => {
  const params = createQfn64Input({
    connectedPinCount: 57,
    includeThermalPad: true,
  })
  const solver = new DogboneFanoutSolver(params)
  solver.solve()

  expect(solver.error).toBeNull()
  expect(solver.failed).toBe(false)
  expect(solver.solved).toBe(true)

  const traces = solver.getOutput()
  expect(traces).toHaveLength(57)

  const auditInput = { ...params.input, traces: [] }
  const drc = validateRoutedCopperDrc({
    inputSrj: auditInput,
    routedSrj: {
      ...auditInput,
      traces: traces.map((trace, index) => ({
        ...trace,
        connection_name: params.input.connections[index]!.name,
      })),
    },
    clearance: 0.1,
    allowBlindAndBuriedVias: false,
  })
  expect(drc.issues).toEqual([])
  expect(drc.valid).toBe(true)
  expect(drc.checkedViaCount).toBe(57)

  await expect(
    snapshot(solver, "QFN64 0.4 mm pitch: 57 signal dogbones + thermal pad"),
  ).toMatchSvgSnapshot(import.meta.path)
})

test("0.4mm-pitch QFN wrapped together with 1D crystal and 2-pin passive escapes without 2D-grid crash", () => {
  const params = createQfn64Input({
    connectedPinCount: 64,
    includeThermalPad: false,
    includeCrystalAndPassive: true,
  })
  const solver = new DogboneFanoutSolver(params)
  solver.solve()

  expect(solver.error).toBeNull()
  expect(solver.solved).toBe(true)
  const traces = solver.getOutput()
  expect(traces).toHaveLength(68)

  const auditInput = { ...params.input, traces: [] }
  const drc = validateRoutedCopperDrc({
    inputSrj: auditInput,
    routedSrj: {
      ...auditInput,
      traces: traces.map((trace, index) => ({
        ...trace,
        connection_name: params.input.connections[index]!.name,
      })),
    },
    clearance: 0.1,
    allowBlindAndBuriedVias: false,
  })
  expect(drc.issues).toEqual([])
  expect(drc.valid).toBe(true)
})

test("unassignable dogbone failure includes actionable per-pad and DRC diagnostics", () => {
  const params = createQfn64Input({
    connectedPinCount: 4,
    includeThermalPad: true,
  })
  // Surround pin 1 with top/bottom keepout obstacles so it has 0 legal local via sites
  params.input.obstacles.push({
    type: "rect",
    center: { x: -3.4625, y: 3.0 },
    width: 7.0,
    height: 7.0,
    layers: ["bottom"],
    connectedTo: [],
  })

  const solver = new DogboneFanoutSolver(params)
  solver.solve()
  expect(solver.failed).toBe(true)
  expect(solver.error).toContain(
    "No complete local dogbone assignment within clearance/search limits",
  )
  expect(solver.error).toContain("component U1")
  expect(solver.error).toContain("U1_GPIO_1")
  expect(solver.error).toContain("viaDiameter=0.6mm")
})
