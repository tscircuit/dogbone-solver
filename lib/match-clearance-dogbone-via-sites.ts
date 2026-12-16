import {
  type DogboneViaSiteGeometryRules,
  getComponentDogboneViaSiteCandidates,
  type Point2D,
  type PreparedBus,
} from "@tscircuit/fanout-solver"
import type { Obstacle, SimpleRouteBounds } from "./types"

const EPSILON = 1e-9
const DEFAULT_MAXIMUM_SEARCH_STATES = 100_000
const RING_COUNT = 7

const OCTILINEAR_RAYS: readonly [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
]

export interface LocalDogbonePlacement {
  via: Point2D
  elbow?: Point2D
}

interface LocalSegment {
  start: Point2D
  end: Point2D
  width: number
  layer: string
}

interface LocalCandidate {
  connectionIndex: number
  point: Point2D
  elbow?: Point2D
  sourceSegments: readonly LocalSegment[]
  pathLength: number
  isOutward: boolean
  isDirect: boolean
}

function distance(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function distancePointToSegment(
  point: Point2D,
  start: Point2D,
  end: Point2D,
): number {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const lengthSquared = dx * dx + dy * dy
  const rawT =
    lengthSquared < EPSILON
      ? 0
      : ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared
  const t = Math.max(0, Math.min(1, rawT))
  return Math.hypot(point.x - (start.x + t * dx), point.y - (start.y + t * dy))
}

function cross(origin: Point2D, a: Point2D, b: Point2D): number {
  return (
    (a.x - origin.x) * (b.y - origin.y) - (a.y - origin.y) * (b.x - origin.x)
  )
}

function segmentsProperlyCross(
  a: Point2D,
  b: Point2D,
  c: Point2D,
  d: Point2D,
): boolean {
  const d1 = cross(c, d, a)
  const d2 = cross(c, d, b)
  const d3 = cross(a, b, c)
  const d4 = cross(a, b, d)
  return (
    ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
    ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
  )
}

function distanceSegmentToSegment(
  firstStart: Point2D,
  firstEnd: Point2D,
  secondStart: Point2D,
  secondEnd: Point2D,
): number {
  if (segmentsProperlyCross(firstStart, firstEnd, secondStart, secondEnd)) {
    return 0
  }
  return Math.min(
    distancePointToSegment(firstStart, secondStart, secondEnd),
    distancePointToSegment(firstEnd, secondStart, secondEnd),
    distancePointToSegment(secondStart, firstStart, firstEnd),
    distancePointToSegment(secondEnd, firstStart, firstEnd),
  )
}

function toObstacleLocalPoint(point: Point2D, obstacle: Obstacle): Point2D {
  const rotationRadians = (-(obstacle.ccwRotationDegrees ?? 0) * Math.PI) / 180
  const dx = point.x - obstacle.center.x
  const dy = point.y - obstacle.center.y
  return {
    x: dx * Math.cos(rotationRadians) - dy * Math.sin(rotationRadians),
    y: dx * Math.sin(rotationRadians) + dy * Math.cos(rotationRadians),
  }
}

function distancePointToObstacle(point: Point2D, obstacle: Obstacle): number {
  if (obstacle.shape === "circle") {
    return Math.max(0, distance(point, obstacle.center) - obstacle.width / 2)
  }
  const localPoint = toObstacleLocalPoint(point, obstacle)
  const dx = Math.max(Math.abs(localPoint.x) - obstacle.width / 2, 0)
  const dy = Math.max(Math.abs(localPoint.y) - obstacle.height / 2, 0)
  return Math.hypot(dx, dy)
}

function distanceSegmentToObstacle(
  segment: LocalSegment,
  obstacle: Obstacle,
): number {
  if (obstacle.shape === "circle") {
    return Math.max(
      0,
      distancePointToSegment(obstacle.center, segment.start, segment.end) -
        obstacle.width / 2,
    )
  }
  const localStart = toObstacleLocalPoint(segment.start, obstacle)
  const localEnd = toObstacleLocalPoint(segment.end, obstacle)
  if (
    Math.abs(localStart.x) <= obstacle.width / 2 + EPSILON &&
    Math.abs(localStart.y) <= obstacle.height / 2 + EPSILON
  ) {
    return 0
  }
  if (
    Math.abs(localEnd.x) <= obstacle.width / 2 + EPSILON &&
    Math.abs(localEnd.y) <= obstacle.height / 2 + EPSILON
  ) {
    return 0
  }
  const halfW = obstacle.width / 2
  const halfH = obstacle.height / 2
  const corners: Point2D[] = [
    { x: -halfW, y: -halfH },
    { x: halfW, y: -halfH },
    { x: halfW, y: halfH },
    { x: -halfW, y: halfH },
  ]
  let minimumDistance = Number.POSITIVE_INFINITY
  for (let i = 0; i < corners.length; i++) {
    minimumDistance = Math.min(
      minimumDistance,
      distanceSegmentToSegment(
        localStart,
        localEnd,
        corners[i]!,
        corners[(i + 1) % corners.length]!,
      ),
    )
  }
  return minimumDistance
}

function segmentsAreClear(
  first: LocalSegment,
  second: LocalSegment,
  clearance: number,
): boolean {
  if (first.layer !== second.layer) return true
  const requiredDistance = (first.width + second.width) / 2 + clearance
  return (
    distanceSegmentToSegment(
      first.start,
      first.end,
      second.start,
      second.end,
    ) >=
    requiredDistance - EPSILON
  )
}

function isStraightOr45(a: Point2D, b: Point2D): boolean {
  const dx = Math.abs(b.x - a.x)
  const dy = Math.abs(b.y - a.y)
  return dx <= 1e-6 || dy <= 1e-6 || Math.abs(dx - dy) <= 1e-6
}

function findMinRayStepClearingSourcePad(params: {
  origin: Point2D
  ray: readonly [number, number]
  sourceObstacle: Obstacle
  requiredClearance: number
}): number {
  const { origin, ray, sourceObstacle, requiredClearance } = params
  const [sx, sy] = ray
  let lo = 0
  let hi =
    Math.hypot(sourceObstacle.width, sourceObstacle.height) +
    requiredClearance +
    0.5
  for (let iter = 0; iter < 28; iter++) {
    const mid = (lo + hi) / 2
    const candidate = { x: origin.x + sx * mid, y: origin.y + sy * mid }
    if (
      distancePointToObstacle(candidate, sourceObstacle) >=
      requiredClearance - EPSILON
    ) {
      hi = mid
    } else {
      lo = mid
    }
  }
  return Math.ceil((hi + 1e-4) * 1e5) / 1e5
}

function getClearanceCandidatesForBus(params: {
  bus: PreparedBus
  rules: DogboneViaSiteGeometryRules
  bounds: SimpleRouteBounds
  boardEdgeClearance: number
}): LocalCandidate[][] {
  const { bus, rules, bounds, boardEdgeClearance } = params
  const obstacles = [
    ...new Set([
      ...(bus.componentObstacles as Obstacle[]),
      ...((rules.additionalObstacles as readonly Obstacle[] | undefined) ?? []),
    ]),
  ]
  const centroid =
    bus.componentObstacles.length > 0
      ? {
          x:
            bus.componentObstacles.reduce((sum, o) => sum + o.center.x, 0) /
            bus.componentObstacles.length,
          y:
            bus.componentObstacles.reduce((sum, o) => sum + o.center.y, 0) /
            bus.componentObstacles.length,
        }
      : { x: 0, y: 0 }

  const requiredPadClearance = rules.viaDiameter / 2 + rules.clearance
  const boardMargin = rules.viaDiameter / 2 + boardEdgeClearance
  const ringStep = Math.max(0.25, (rules.viaDiameter + rules.clearance) * 0.5)

  return bus.connections.map((preparedConnection, orderIndex) => {
    const source = {
      x: preparedConnection.sourcePoint.x,
      y: preparedConnection.sourcePoint.y,
    }
    const sourceObstacle = preparedConnection.sourceObstacle as Obstacle
    const fixedPoint = rules.fixedViaPointsByConnectionIndex?.get(
      preparedConnection.connectionIndex,
    )

    const rawProposals: { point: Point2D; elbow?: Point2D }[] = []
    if (fixedPoint) {
      rawProposals.push({ point: fixedPoint })
    } else {
      // 1. Direct single-segment octilinear escapes from pad center
      for (const ray of OCTILINEAR_RAYS) {
        const [sx, sy] = ray
        const minStep = findMinRayStepClearingSourcePad({
          origin: source,
          ray,
          sourceObstacle,
          requiredClearance: requiredPadClearance,
        })
        for (let ring = 0; ring < RING_COUNT; ring++) {
          const step = Math.round((minStep + ring * ringStep) * 1e5) / 1e5
          rawProposals.push({
            point: {
              x: sx === 0 ? source.x : source.x + sx * step,
              y: sy === 0 ? source.y : source.y + sy * step,
            },
          })
        }
      }

      // 2. Pad-tip octilinear jogs (straight out past elongated pad tip, then +-45 deg)
      const majorAxes: readonly [number, number][] =
        sourceObstacle.width >= sourceObstacle.height - EPSILON
          ? [
              [1, 0],
              [-1, 0],
            ]
          : [
              [0, 1],
              [0, -1],
            ]
      const halfSpan = Math.max(sourceObstacle.width, sourceObstacle.height) / 2
      const tipStubOffsets = [
        Math.round((halfSpan + rules.traceWidth / 2 + rules.clearance) * 1e5) /
          1e5,
        Math.round(
          (halfSpan + rules.traceWidth / 2 + rules.clearance + 0.35) * 1e5,
        ) / 1e5,
      ]
      for (const [ax, ay] of majorAxes) {
        const diagRays: readonly [number, number][] =
          ax !== 0
            ? [
                [ax, 1],
                [ax, -1],
              ]
            : [
                [1, ay],
                [-1, ay],
              ]
        for (const stub of tipStubOffsets) {
          const elbow = {
            x: ax === 0 ? source.x : source.x + ax * stub,
            y: ay === 0 ? source.y : source.y + ay * stub,
          }
          for (const ray of diagRays) {
            const [sx, sy] = ray
            const minDiag = findMinRayStepClearingSourcePad({
              origin: elbow,
              ray,
              sourceObstacle,
              requiredClearance: requiredPadClearance,
            })
            for (let ring = 0; ring < 5; ring++) {
              const step = Math.round((minDiag + ring * ringStep) * 1e5) / 1e5
              rawProposals.push({
                elbow,
                point: {
                  x: elbow.x + sx * step,
                  y: elbow.y + sy * step,
                },
              })
            }
          }
        }
      }
    }

    const radialOutX = source.x - centroid.x
    const radialOutY = source.y - centroid.y
    const preferInwardFirst = orderIndex % 2 === 1
    const candidates: LocalCandidate[] = []

    for (const { point, elbow } of rawProposals) {
      if (elbow) {
        if (!isStraightOr45(source, elbow) || !isStraightOr45(elbow, point)) {
          continue
        }
      } else if (!isStraightOr45(source, point)) {
        continue
      }
      if (
        point.x < bounds.minX + boardMargin - EPSILON ||
        point.x > bounds.maxX - boardMargin + EPSILON ||
        point.y < bounds.minY + boardMargin - EPSILON ||
        point.y > bounds.maxY - boardMargin + EPSILON
      ) {
        continue
      }
      if (
        candidates.some(
          (existing) =>
            distance(existing.point, point) <= 1e-6 &&
            Boolean(existing.elbow) === Boolean(elbow) &&
            (!elbow ||
              !existing.elbow ||
              distance(existing.elbow, elbow) <= 1e-6),
        )
      ) {
        continue
      }

      const clearsAllObstacles = obstacles.every(
        (obstacle) =>
          (obstacle.isCopperPour &&
            !obstacle.layers.includes(preparedConnection.sourceLayer)) ||
          distancePointToObstacle(point, obstacle) >=
            requiredPadClearance - EPSILON,
      )
      if (!clearsAllObstacles) continue

      const sourceSegments: LocalSegment[] = elbow
        ? [
            {
              start: source,
              end: elbow,
              width: rules.traceWidth,
              layer: preparedConnection.sourceLayer,
            },
            {
              start: elbow,
              end: point,
              width: rules.traceWidth,
              layer: preparedConnection.sourceLayer,
            },
          ]
        : [
            {
              start: source,
              end: point,
              width: rules.traceWidth,
              layer: preparedConnection.sourceLayer,
            },
          ]

      const requiredSegmentObstacleClearance =
        rules.traceWidth / 2 + rules.clearance
      const segmentsClearObstacles = sourceSegments.every((seg) =>
        obstacles.every(
          (obstacle) =>
            obstacle === sourceObstacle ||
            !obstacle.layers.includes(seg.layer) ||
            distanceSegmentToObstacle(seg, obstacle) >=
              requiredSegmentObstacleClearance - EPSILON,
        ),
      )
      if (!segmentsClearObstacles) continue

      const clearsRoutedSegments = (rules.blockingSegments ?? []).every(
        (blocker) => {
          if (blocker.connectionIndex === preparedConnection.connectionIndex) {
            return true
          }
          if (
            rules.canShareCopper?.(
              preparedConnection.connectionIndex,
              blocker.connectionIndex,
            )
          ) {
            return true
          }
          const viaToTrace =
            rules.viaDiameter / 2 + blocker.segment.width / 2 + rules.clearance
          if (
            distancePointToSegment(
              point,
              blocker.segment.start,
              blocker.segment.end,
            ) <
            viaToTrace - EPSILON
          ) {
            return false
          }
          return sourceSegments.every(
            (seg) =>
              blocker.segment.layer !== seg.layer ||
              segmentsAreClear(
                seg,
                blocker.segment as LocalSegment,
                rules.clearance,
              ),
          )
        },
      )
      if (!clearsRoutedSegments) continue

      const clearsRoutedVias = (rules.blockingVias ?? []).every((blocker) => {
        if (blocker.connectionIndex === preparedConnection.connectionIndex) {
          return true
        }
        if (
          distance(point, blocker.center) <
          (rules.viaDiameter + blocker.diameter) / 2 + rules.clearance - EPSILON
        ) {
          return false
        }
        if (!blocker.spanLayers.includes(preparedConnection.sourceLayer)) {
          return true
        }
        const req =
          blocker.diameter / 2 + rules.traceWidth / 2 + rules.clearance
        return sourceSegments.every(
          (seg) =>
            distancePointToSegment(blocker.center, seg.start, seg.end) >=
            req - EPSILON,
        )
      })
      if (!clearsRoutedVias) continue

      const dot =
        (point.x - source.x) * radialOutX + (point.y - source.y) * radialOutY
      const pathLength = sourceSegments.reduce(
        (sum, seg) => sum + distance(seg.start, seg.end),
        0,
      )
      candidates.push({
        connectionIndex: preparedConnection.connectionIndex,
        point,
        elbow,
        sourceSegments,
        pathLength,
        isOutward: dot >= -EPSILON,
        isDirect: !elbow,
      })
    }

    return candidates.toSorted((first, second) => {
      const firstPreferredDirection = preferInwardFirst
        ? !first.isOutward
        : first.isOutward
      const secondPreferredDirection = preferInwardFirst
        ? !second.isOutward
        : second.isOutward
      const firstScore =
        first.pathLength +
        (firstPreferredDirection ? 0 : 0.05) +
        (first.isDirect ? 0 : 0.04)
      const secondScore =
        second.pathLength +
        (secondPreferredDirection ? 0 : 0.05) +
        (second.isDirect ? 0 : 0.04)
      return (
        firstScore - secondScore ||
        first.point.x - second.point.x ||
        first.point.y - second.point.y
      )
    })
  })
}

function candidatesAreMutuallyClear(
  first: LocalCandidate,
  second: LocalCandidate,
  rules: DogboneViaSiteGeometryRules,
): boolean {
  const canShareCopper =
    rules.canShareCopper?.(first.connectionIndex, second.connectionIndex) ??
    false
  const requiredHoleSeparation = rules.viaHoleDiameter
    ? rules.viaHoleDiameter + (rules.holeToHoleClearance ?? rules.clearance)
    : 0
  const requiredViaSeparation = canShareCopper
    ? requiredHoleSeparation
    : Math.max(rules.viaDiameter + rules.clearance, requiredHoleSeparation)
  if (distance(first.point, second.point) < requiredViaSeparation - EPSILON) {
    return false
  }
  if (canShareCopper) return true
  const requiredViaToTraceClearance =
    rules.viaDiameter / 2 + rules.traceWidth / 2 + rules.clearance
  for (const seg of second.sourceSegments) {
    if (
      distancePointToSegment(first.point, seg.start, seg.end) <
      requiredViaToTraceClearance - EPSILON
    ) {
      return false
    }
  }
  for (const seg of first.sourceSegments) {
    if (
      distancePointToSegment(second.point, seg.start, seg.end) <
      requiredViaToTraceClearance - EPSILON
    ) {
      return false
    }
  }
  for (const segA of first.sourceSegments) {
    for (const segB of second.sourceSegments) {
      if (!segmentsAreClear(segA, segB, rules.clearance)) {
        return false
      }
    }
  }
  return true
}

export interface ClearanceDogboneMatchResult {
  placements: Map<number, LocalDogbonePlacement> | null
  candidateCountsByConnectionIndex: Map<number, number>
  hitSearchLimit: boolean
  consumedSearchStates: number
  maximumSearchStates: number
}

export function matchClearanceDogboneViaSites(params: {
  bus: PreparedBus
  rules: DogboneViaSiteGeometryRules
  bounds: SimpleRouteBounds
  boardEdgeClearance: number
  allowPartial?: boolean
}): ClearanceDogboneMatchResult {
  const {
    bus,
    rules,
    bounds,
    boardEdgeClearance,
    allowPartial = false,
  } = params
  const maximumSearchStates =
    rules.maximumSearchStates ?? DEFAULT_MAXIMUM_SEARCH_STATES
  const candidateLists = getClearanceCandidatesForBus({
    bus,
    rules,
    bounds,
    boardEdgeClearance,
  })
  const candidateCountsByConnectionIndex = new Map<number, number>()
  bus.connections.forEach((connection, index) => {
    candidateCountsByConnectionIndex.set(
      connection.connectionIndex,
      candidateLists[index]!.length,
    )
  })

  if (
    !allowPartial &&
    candidateLists.some((candidates) => candidates.length === 0)
  ) {
    return {
      placements: null,
      candidateCountsByConnectionIndex,
      hitSearchLimit: false,
      consumedSearchStates: 0,
      maximumSearchStates,
    }
  }

  const activeIndices = candidateLists
    .map((candidates, idx) => (candidates.length > 0 ? idx : -1))
    .filter((idx) => idx >= 0)

  if (activeIndices.length === 0) {
    return {
      placements: new Map(),
      candidateCountsByConnectionIndex,
      hitSearchLimit: false,
      consumedSearchStates: 0,
      maximumSearchStates,
    }
  }

  const compatibilityCache = new Map<
    LocalCandidate,
    Map<LocalCandidate, boolean>
  >()
  const areCompatible = (a: LocalCandidate, b: LocalCandidate): boolean => {
    const cached = compatibilityCache.get(a)?.get(b)
    if (cached !== undefined) return cached
    const ok = candidatesAreMutuallyClear(a, b, rules)
    let mapA = compatibilityCache.get(a)
    if (!mapA) {
      mapA = new Map()
      compatibilityCache.set(a, mapA)
    }
    mapA.set(b, ok)
    let mapB = compatibilityCache.get(b)
    if (!mapB) {
      mapB = new Map()
      compatibilityCache.set(b, mapB)
    }
    mapB.set(a, ok)
    return ok
  }

  let consumedSearchStates = 0
  let hitSearchLimit = false
  const assigned = new Map<number, LocalCandidate>()

  const search = (
    remainingIndices: readonly number[],
    domains: ReadonlyMap<number, readonly LocalCandidate[]>,
  ): boolean => {
    consumedSearchStates++
    if (consumedSearchStates > maximumSearchStates) {
      hitSearchLimit = true
      return false
    }
    if (remainingIndices.length === 0) return true

    let bestPos = 0
    let bestIndex = remainingIndices[0]!
    let bestViable = domains.get(bestIndex)!
    for (let pos = 1; pos < remainingIndices.length; pos++) {
      const idx = remainingIndices[pos]!
      const viable = domains.get(idx)!
      if (viable.length < bestViable.length) {
        bestPos = pos
        bestIndex = idx
        bestViable = viable
        if (viable.length <= 1) break
      }
    }
    if (bestViable.length === 0) return false

    const nextRemaining = [
      ...remainingIndices.slice(0, bestPos),
      ...remainingIndices.slice(bestPos + 1),
    ]
    for (const candidate of bestViable) {
      let deadEnd = false
      const nextDomains = new Map<number, readonly LocalCandidate[]>()
      for (const otherIdx of nextRemaining) {
        const currentDomain = domains.get(otherIdx)!
        const filtered = currentDomain.filter((other) =>
          areCompatible(candidate, other),
        )
        if (filtered.length === 0) {
          deadEnd = true
          break
        }
        nextDomains.set(otherIdx, filtered)
      }
      if (deadEnd) continue
      assigned.set(bestIndex, candidate)
      if (search(nextRemaining, nextDomains)) return true
      assigned.delete(bestIndex)
      if (hitSearchLimit) break
    }
    return false
  }

  const initialDomains = new Map<number, readonly LocalCandidate[]>(
    activeIndices.map((idx) => [idx, candidateLists[idx]!]),
  )

  if (search(activeIndices, initialDomains)) {
    const result = new Map<number, LocalDogbonePlacement>()
    for (const [idx, candidate] of assigned) {
      result.set(bus.connections[idx]!.connectionIndex, {
        via: { ...candidate.point },
        elbow: candidate.elbow ? { ...candidate.elbow } : undefined,
      })
    }
    return {
      placements: result,
      candidateCountsByConnectionIndex,
      hitSearchLimit,
      consumedSearchStates,
      maximumSearchStates,
    }
  }

  if (allowPartial) {
    const greedy = new Map<number, LocalDogbonePlacement>()
    const chosenList: LocalCandidate[] = []
    const ordered = [...activeIndices].toSorted(
      (a, b) =>
        candidateLists[a]!.length - candidateLists[b]!.length ||
        bus.connections[a]!.connectionIndex -
          bus.connections[b]!.connectionIndex,
    )
    for (const idx of ordered) {
      const viable = candidateLists[idx]!.find((candidate) =>
        chosenList.every((chosen) => areCompatible(candidate, chosen)),
      )
      if (viable) {
        chosenList.push(viable)
        greedy.set(bus.connections[idx]!.connectionIndex, {
          via: { ...viable.point },
          elbow: viable.elbow ? { ...viable.elbow } : undefined,
        })
      }
    }
    return {
      placements: greedy,
      candidateCountsByConnectionIndex,
      hitSearchLimit,
      consumedSearchStates,
      maximumSearchStates,
    }
  }

  return {
    placements: null,
    candidateCountsByConnectionIndex,
    hitSearchLimit,
    consumedSearchStates,
    maximumSearchStates,
  }
}

export function shouldUseClearanceDogboneFallback(params: {
  bus: PreparedBus
  rules: DogboneViaSiteGeometryRules
}): boolean {
  const { bus, rules } = params
  if (bus.xCoordinates.length < 2 || bus.yCoordinates.length < 2) {
    return true
  }
  const spanX = bus.componentBounds.maxX - bus.componentBounds.minX
  const spanY = bus.componentBounds.maxY - bus.componentBounds.minY
  const hasElongatedPad = bus.componentObstacles.some(
    (pad) => Math.abs(pad.width - pad.height) > 1e-6,
  )
  const isHollowOrPerimeterLayout =
    bus.componentObstacles.length <
    bus.xCoordinates.length * bus.yCoordinates.length
  if (
    !hasElongatedPad &&
    !isHollowOrPerimeterLayout &&
    rules.viaDiameter > Math.max(spanX, spanY) + EPSILON
  ) {
    return false
  }
  const componentOnlyCandidates = getComponentDogboneViaSiteCandidates([bus], {
    viaDiameter: rules.viaDiameter,
    viaHoleDiameter: rules.viaHoleDiameter,
    traceWidth: rules.traceWidth,
    clearance: rules.clearance,
    holeToHoleClearance: rules.holeToHoleClearance,
  })
  const coveredConnections = new Set(
    componentOnlyCandidates.map((candidate) => candidate.connectionIndex),
  )
  return coveredConnections.size < bus.connections.length
}

export function formatDogboneAssignmentDiagnostics(params: {
  bus: PreparedBus
  rules: DogboneViaSiteGeometryRules
  connectionNameByIndex: (connectionIndex: number) => string
  fallbackResult?: ClearanceDogboneMatchResult
}): string {
  const { bus, rules, connectionNameByIndex, fallbackResult } = params
  let counts = fallbackResult?.candidateCountsByConnectionIndex
  if (!counts) {
    counts = new Map<number, number>()
    for (const connection of bus.connections) {
      counts.set(connection.connectionIndex, 0)
    }
    if (bus.xCoordinates.length >= 2 && bus.yCoordinates.length >= 2) {
      for (const candidate of getComponentDogboneViaSiteCandidates(
        [bus],
        rules,
      )) {
        counts.set(
          candidate.connectionIndex,
          (counts.get(candidate.connectionIndex) ?? 0) + 1,
        )
      }
    }
  }

  const zeroSiteLabels: string[] = []
  const constrainedLabels: { label: string; count: number }[] = []
  for (const connection of bus.connections) {
    const count = counts.get(connection.connectionIndex) ?? 0
    const connName = connectionNameByIndex(connection.connectionIndex)
    const portId = connection.sourcePoint.pcb_port_id
    const label =
      portId && portId !== connName ? `${connName} (${portId})` : connName
    if (count === 0) {
      zeroSiteLabels.push(label)
    } else {
      constrainedLabels.push({ label, count })
    }
  }

  const rulesSummary = `viaDiameter=${rules.viaDiameter}mm, viaHoleDiameter=${rules.viaHoleDiameter ?? "n/a"}mm, traceWidth=${rules.traceWidth}mm, clearance=${rules.clearance}mm`
  if (zeroSiteLabels.length > 0) {
    const shown = zeroSiteLabels.slice(0, 8).join(", ")
    const extra =
      zeroSiteLabels.length > 8 ? ` (+${zeroSiteLabels.length - 8} more)` : ""
    return `component ${bus.componentId}: ${zeroSiteLabels.length}/${bus.connections.length} pads had 0 legal local via sites [${shown}${extra}]; ${rulesSummary}`
  }

  if (fallbackResult?.hitSearchLimit) {
    return `component ${bus.componentId}: hit search limit of ${fallbackResult.maximumSearchStates} states across ${bus.connections.length} pads; ${rulesSummary}`
  }

  const tightest = constrainedLabels
    .toSorted((a, b) => a.count - b.count)
    .slice(0, 6)
    .map((item) => `${item.label}:${item.count}`)
    .join(", ")
  return `component ${bus.componentId}: mutual via/trace clearance conflict across ${bus.connections.length} pads (candidates per pad: ${tightest}); ${rulesSummary}`
}
