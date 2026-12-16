import { BaseSolver } from "@tscircuit/solver-utils"
import {
  matchComponentDogboneViaSites,
  type PreparedBus,
  type DogboneViaSiteGeometryRules,
} from "@tscircuit/fanout-solver"
import { layer_ref, type PcbPort, type SourceTrace } from "circuit-json"
import type { GraphicsObject } from "graphics-debug"
import type { SimpleRouteJson, SimplifiedPcbTrace } from "./types"
import { getViaBoardLayers } from "./get-via-board-layers"
import {
  formatDogboneAssignmentDiagnostics,
  matchClearanceDogboneViaSites,
  shouldUseClearanceDogboneFallback,
} from "./match-clearance-dogbone-via-sites"
import { matchSitesLeavingUnassignablePads } from "./match-sites-leaving-unassignable-pads"

/** Serializable board-world points in mm: +X right, +Y up, +Z above,
 * right-handed. Pad placement/rotation/reflection has already been applied. */
export interface DogboneFanoutSolverInput {
  input: SimpleRouteJson
  fanoutRoutingLayers?: string[]
  /**
   * When true, source pads without a legal adjacent via site (for example a
   * BGA ball over a back-side capacitor pad) are left without a dogbone
   * instead of failing the whole fanout. Every other pad still receives a
   * mutually clear site; skipped pads stay on their connection for a
   * downstream router. Defaults to false: any unassignable pad is an error.
   */
  allowUnassignedPads?: boolean
}

export interface DogboneFanoutTrace extends SimplifiedPcbTrace {
  source_trace_id?: SourceTrace["source_trace_id"]
}

/** Local dogbone assignment, replayable without a Circuit or component tree.
 * Each step advances one component assignment or one validated escape trace. */
export class DogboneFanoutSolver extends BaseSolver {
  phase: "preparing" | "assigning_sites" | "creating_traces" | "complete" =
    "preparing"
  private sources: {
    port: Pick<
      PcbPort,
      "pcb_port_id" | "pcb_component_id" | "x" | "y" | "layers"
    >
    sourceTraceId?: SourceTrace["source_trace_id"]
  }[] = []
  private sites = new Map<number, { x: number; y: number }>()
  private elbows = new Map<number, { x: number; y: number }>()
  /** Connection names left without a dogbone (allowUnassignedPads only). */
  unassignedConnectionNames: string[] = []
  private traces: DogboneFanoutTrace[] = []
  private steps: Generator<void>

  constructor(public readonly params: DogboneFanoutSolverInput) {
    super()
    // One step per bus, one per dogbone trace and, with allowUnassignedPads,
    // one per pad placed singly: at most three per connection.
    this.MAX_ITERATIONS = params.input.connections.length * 3 + 10
    this.steps = this.solveSteps()
  }

  getConstructorParams(): [DogboneFanoutSolverInput] {
    return [this.params]
  }

  _step() {
    try {
      if (this.steps.next().done) {
        this.phase = "complete"
        this.progress = 1
        this.solved = true
      }
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error)
      this.failed = true
    }
  }

  getOutput(): DogboneFanoutTrace[] {
    if (!this.solved)
      throw new Error(this.error ?? "Dogbone fanout is not solved")
    return this.traces
  }

  visualize(): GraphicsObject {
    return {
      rects: this.params.input.obstacles
        .filter((pad) => pad.shape !== "circle")
        .map((pad) => ({
          center: pad.center,
          width: pad.width,
          height: pad.height,
          fill: "rgba(200,40,40,0.3)",
        })),
      circles: [
        ...this.params.input.obstacles
          .filter((pad) => pad.shape === "circle")
          .map((pad) => ({
            center: pad.center,
            radius: pad.width / 2,
            fill: "rgba(200,40,40,0.3)",
          })),
        ...[...this.sites.values()].map((center) => ({
          center,
          radius:
            (this.params.input.minViaPadDiameter ??
              this.params.input.minViaDiameter ??
              0.6) / 2,
          fill: "orange",
        })),
      ],
      lines: [...this.sites].map(([index, via]) => {
        const elbow = this.elbows.get(index)
        return {
          points: elbow
            ? [this.sources[index]!.port, elbow, via]
            : [this.sources[index]!.port, via],
          strokeColor: "orange",
          strokeWidth: this.params.input.minTraceWidth,
        }
      }),
    }
  }

  private *solveSteps(): Generator<void> {
    const { input, fanoutRoutingLayers } = this.params
    const traceWidth = input.minTraceWidth
    const clearance = input.minTraceToPadEdgeClearance ?? 0.1
    const viaDiameter = input.minViaPadDiameter ?? input.minViaDiameter ?? 0.6
    const holeDiameter = input.minViaHoleDiameter ?? 0.3
    const viaClearance = input.minViaEdgeToPadEdgeClearance ?? clearance
    const boardEdgeClearance = input.minBoardEdgeClearance ?? clearance
    const holeClearance =
      input.minViaHoleEdgeToViaHoleEdgeClearance ?? clearance
    this.sources = input.connections.map((connection) => {
      const point = connection.pointsToConnect.find(
        (point) =>
          point.pcb_port_id &&
          input.obstacles.some(
            (pad) =>
              pad.componentId &&
              Math.hypot(pad.center.x - point.x, pad.center.y - point.y) < 1e-6,
          ),
      )
      if (!point?.pcb_port_id)
        throw new Error(
          `Dogbone connection ${connection.name} has no source pad`,
        )
      const pad = input.obstacles.find(
        (pad) =>
          pad.componentId &&
          Math.hypot(pad.center.x - point.x, pad.center.y - point.y) < 1e-6,
      )!
      return {
        port: {
          pcb_port_id: point.pcb_port_id,
          pcb_component_id: pad.componentId!,
          x: point.x,
          y: point.y,
          layers: [layer_ref.parse(point.layer)],
        },
        sourceTraceId: connection.source_trace_id,
      }
    })
    const sources = this.sources
    const layers = getViaBoardLayers(input.layerCount)
    const allowedLayers = fanoutRoutingLayers ?? layers
    if (
      allowedLayers.some(
        (layer) => !layers.some((boardLayer) => boardLayer === layer),
      )
    )
      throw new Error("Dogbone fanout targets an unavailable board layer")
    const buses: PreparedBus[] = []
    const targets = sources.map(({ port, sourceTraceId }, connectionIndex) => {
      const sourceObstacle = input.obstacles.find(
        (obstacle) =>
          obstacle.componentId === port.pcb_component_id &&
          Math.hypot(obstacle.center.x - port.x, obstacle.center.y - port.y) <
            1e-6,
      )
      if (!sourceObstacle)
        throw new Error(
          "Dogbone fanout requires a component pad at each source port",
        )
      if (port.layers.length !== 1 || !layers.includes(port.layers[0]!)) {
        throw new Error("Dogbone fanout requires a single-layer SMT source pad")
      }
      const sourceLayer = port.layers[0]!
      const targetLayer = allowedLayers.find((layer) => layer !== sourceLayer)
      if (!targetLayer)
        throw new Error(
          "Dogbone fanout requires a legal layer distinct from the source pad",
        )
      let bus = buses.find(
        (bus) => bus.componentId === sourceObstacle.componentId,
      )
      if (!bus) {
        const pads = input.obstacles.filter(
          (obstacle) => obstacle.componentId === sourceObstacle.componentId,
        )
        const xs = [
          ...new Set(pads.map((pad) => Math.round(pad.center.x * 1e6) / 1e6)),
        ].sort((a, b) => a - b)
        const ys = [
          ...new Set(pads.map((pad) => Math.round(pad.center.y * 1e6) / 1e6)),
        ].sort((a, b) => a - b)
        const pitch = (coordinates: number[]) =>
          coordinates.length >= 2
            ? Math.min(
                ...coordinates.slice(1).map((v, i) => v - coordinates[i]!),
              )
            : Number.POSITIVE_INFINITY
        bus = {
          busId: sourceObstacle.componentId!,
          componentId: sourceObstacle.componentId!,
          componentObstacles: pads,
          connections: [],
          direction: "down",
          // Local pad-to-via escapes require straight/45-degree candidates.
          termination: { type: "plane", layer: targetLayer },
          componentBounds: {
            minX: xs[0]!,
            maxX: xs.at(-1)!,
            minY: ys[0]!,
            maxY: ys.at(-1)!,
          },
          sharedBoundary: input.bounds,
          xCoordinates: xs,
          yCoordinates: ys,
          pitchX: pitch(xs),
          pitchY: pitch(ys),
        }
        buses.push(bus)
      }
      const sourcePoint = {
        x: port.x,
        y: port.y,
        layer: sourceLayer,
        pcb_port_id: port.pcb_port_id,
      }
      bus.connections.push({
        connectionIndex,
        connection: { name: port.pcb_port_id, pointsToConnect: [sourcePoint] },
        sourcePoint,
        sourcePointIndex: 0,
        sourceLayer,
        sourceObstacle,
        targetPoint: sourcePoint,
      })
      return { sourceTraceId, port, sourceLayer, targetLayer }
    })
    const sites = this.sites
    const elbows = this.elbows
    const blockingSegments: NonNullable<
      DogboneViaSiteGeometryRules["blockingSegments"]
    >[number][] = []
    const blockingVias: NonNullable<
      DogboneViaSiteGeometryRules["blockingVias"]
    >[number][] = []
    // Earlier phases own immutable copper. Share sites only with an explicitly
    // matching net; unnamed traces must never accidentally become same-net.
    for (const [traceIndex, trace] of (input.traces ?? []).entries()) {
      const aliases = [trace.connection_name, trace.source_trace_id].filter(
        Boolean,
      )
      const owner = input.connections.findIndex((connection) =>
        [connection.name, connection.source_trace_id].some(
          (id) => id && aliases.includes(id),
        ),
      )
      const connectionIndex = owner >= 0 ? owner : -traceIndex - 1
      for (const [index, point] of trace.route.entries()) {
        const prior = trace.route[index - 1]
        if (
          point.route_type === "wire" &&
          prior?.route_type === "wire" &&
          point.layer === prior.layer
        ) {
          blockingSegments.push({
            connectionIndex,
            segment: {
              start: prior,
              end: point,
              width: Math.max(prior.width, point.width),
              layer: point.layer,
            },
          })
        } else if (point.route_type === "via" && prior?.route_type === "wire") {
          blockingSegments.push({
            connectionIndex,
            segment: {
              start: prior,
              end: point,
              width: prior.width,
              layer: prior.layer,
            },
          })
        } else if (point.route_type === "wire" && prior?.route_type === "via") {
          blockingSegments.push({
            connectionIndex,
            segment: {
              start: prior,
              end: point,
              width: point.width,
              layer: point.layer,
            },
          })
        }
        // The barrel still blocks every spanned layer when it also terminates
        // a segment. Logical endpoints alone do not describe its copper land.
        if (point.route_type === "via") {
          const from = layers.indexOf(
            point.from_layer as (typeof layers)[number],
          )
          const to = layers.indexOf(point.to_layer as (typeof layers)[number])
          blockingVias.push({
            connectionIndex,
            center: point,
            diameter: point.via_diameter ?? viaDiameter,
            spanLayers:
              point.layers ??
              (from >= 0 && to >= 0
                ? layers.slice(Math.min(from, to), Math.max(from, to) + 1)
                : layers),
          })
        }
      }
    }
    for (const bus of buses) {
      this.phase = "assigning_sites"
      yield
      const rules: DogboneViaSiteGeometryRules = {
        traceWidth,
        clearance: Math.max(clearance, viaClearance),
        viaDiameter,
        viaHoleDiameter: holeDiameter,
        holeToHoleClearance: holeClearance,
        additionalObstacles: input.obstacles,
        blockingSegments,
        blockingVias,
      }
      const isTwoDimensionalGrid =
        bus.xCoordinates.length >= 2 && bus.yCoordinates.length >= 2
      let assignment = isTwoDimensionalGrid
        ? matchComponentDogboneViaSites([bus], rules)
        : null
      const useClearanceFallback =
        (!assignment || assignment.size !== bus.connections.length) &&
        shouldUseClearanceDogboneFallback({ bus, rules })
      let fallbackResult:
        | ReturnType<typeof matchClearanceDogboneViaSites>
        | undefined
      if (useClearanceFallback) {
        fallbackResult = matchClearanceDogboneViaSites({
          bus,
          rules,
          bounds: input.bounds,
          boardEdgeClearance,
          allowPartial: Boolean(this.params.allowUnassignedPads),
        })
        assignment = fallbackResult.placements
          ? new Map(
              [...fallbackResult.placements].map(([idx, placement]) => [
                idx,
                placement.via,
              ]),
            )
          : null
      }
      if (this.params.allowUnassignedPads) {
        if (
          !useClearanceFallback &&
          (!assignment || assignment.size !== bus.connections.length)
        ) {
          assignment = yield* matchSitesLeavingUnassignablePads({ bus, rules })
        }
        assignment ??= new Map()
        for (const connection of bus.connections) {
          if (!assignment.has(connection.connectionIndex))
            this.unassignedConnectionNames.push(
              input.connections[connection.connectionIndex]!.name,
            )
        }
      } else if (!assignment || assignment.size !== bus.connections.length) {
        const diagnostics = formatDogboneAssignmentDiagnostics({
          bus,
          rules,
          connectionNameByIndex: (idx) => input.connections[idx]!.name,
          fallbackResult,
        })
        throw new Error(
          `No complete local dogbone assignment within clearance/search limits (${diagnostics})`,
        )
      }
      for (const connection of bus.connections) {
        const connectionIndex = connection.connectionIndex
        const via = assignment.get(connectionIndex)
        // Only allowUnassignedPads leaves a pad without a site.
        if (!via) continue
        sites.set(connectionIndex, via)
        const elbow = fallbackResult?.placements?.get(connectionIndex)?.elbow
        if (elbow) {
          elbows.set(connectionIndex, elbow)
          blockingSegments.push(
            {
              connectionIndex,
              segment: {
                start: connection.sourcePoint,
                end: elbow,
                width: traceWidth,
                layer: connection.sourceLayer,
              },
            },
            {
              connectionIndex,
              segment: {
                start: elbow,
                end: via,
                width: traceWidth,
                layer: connection.sourceLayer,
              },
            },
          )
        } else {
          blockingSegments.push({
            connectionIndex,
            segment: {
              start: connection.sourcePoint,
              end: via,
              width: traceWidth,
              layer: connection.sourceLayer,
            },
          })
        }
        blockingVias.push({
          connectionIndex,
          center: via,
          diameter: viaDiameter,
          spanLayers: layers,
        })
      }
    }
    this.phase = "creating_traces"
    for (const [
      index,
      { sourceTraceId, port, sourceLayer, targetLayer },
    ] of targets.entries()) {
      const via = sites.get(index)
      if (!via) {
        // Only allowUnassignedPads leaves a pad without a site.
        if (this.params.allowUnassignedPads) continue
        throw new Error("Dogbone site missing for an assigned pad")
      }
      const elbow = elbows.get(index)
      const waypoints = elbow ? [port, elbow, via] : [port, via]
      for (let stepIdx = 1; stepIdx < waypoints.length; stepIdx++) {
        const dx = Math.abs(waypoints[stepIdx]!.x - waypoints[stepIdx - 1]!.x)
        const dy = Math.abs(waypoints[stepIdx]!.y - waypoints[stepIdx - 1]!.y)
        if (dx > 1e-6 && dy > 1e-6 && Math.abs(dx - dy) > 1e-6)
          throw new Error(
            "Dogbone fanout requires straight or 45-degree local escapes",
          )
      }
      const margin = viaDiameter / 2 + boardEdgeClearance
      if (
        via.x < input.bounds.minX + margin ||
        via.x > input.bounds.maxX - margin ||
        via.y < input.bounds.minY + margin ||
        via.y > input.bounds.maxY - margin
      )
        throw new Error("Dogbone via violates board-edge clearance")
      this.traces.push({
        type: "pcb_trace",
        pcb_trace_id: `dogbone_${port.pcb_port_id}`,
        source_trace_id: sourceTraceId,
        connectsTo: [port.pcb_port_id],
        route: [
          {
            route_type: "wire",
            x: port.x,
            y: port.y,
            layer: sourceLayer,
            width: traceWidth,
          },
          ...(elbow
            ? [
                {
                  route_type: "wire" as const,
                  ...elbow,
                  layer: sourceLayer,
                  width: traceWidth,
                },
              ]
            : []),
          { route_type: "wire", ...via, layer: sourceLayer, width: traceWidth },
          {
            route_type: "via",
            ...via,
            from_layer: sourceLayer,
            to_layer: targetLayer,
            via_diameter: viaDiameter,
            via_hole_diameter: holeDiameter,
            layers,
          },
          { route_type: "wire", ...via, layer: targetLayer, width: traceWidth },
          { route_type: "wire", ...via, layer: targetLayer, width: traceWidth },
        ],
      })
      this.progress = (index + 1) / targets.length
      yield
    }
  }
}
