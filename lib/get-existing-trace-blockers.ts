import type { DogboneViaSiteGeometryRules } from "@tscircuit/fanout-solver"
import type { SimpleRouteJson } from "./types"

export function getExistingTraceBlockers(opts: {
  input: SimpleRouteJson
  layers: string[]
  viaDiameter: number
}): {
  blockingSegments: NonNullable<
    DogboneViaSiteGeometryRules["blockingSegments"]
  >[number][]
  blockingVias: NonNullable<
    DogboneViaSiteGeometryRules["blockingVias"]
  >[number][]
} {
  const { input, layers, viaDiameter } = opts
  const blockingSegments: NonNullable<
    DogboneViaSiteGeometryRules["blockingSegments"]
  >[number][] = []
  const blockingVias: NonNullable<
    DogboneViaSiteGeometryRules["blockingVias"]
  >[number][] = []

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
      if (point.route_type === "via") {
        const from = layers.indexOf(point.from_layer)
        const to = layers.indexOf(point.to_layer)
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

  return { blockingSegments, blockingVias }
}
