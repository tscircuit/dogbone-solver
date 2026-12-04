import {
  type DogboneViaSiteGeometryRules,
  getComponentDogboneViaSiteCandidates,
  matchComponentDogboneViaSites,
  type PreparedBus,
} from "@tscircuit/fanout-solver"

type ConnectionIndex = number
type ViaSite = { x: number; y: number }
type PreparedConnection = PreparedBus["connections"][number]

// Conservative margin so borderline clearances are always delegated to
// fanout-solver's exact matcher rather than skipped by the local filter.
const CONFLICT_MARGIN = 1e-6
const MAX_REPAIR_NEIGHBORHOOD = 24
const REPAIR_MAX_SEARCH_STATES = 2_000

/** Statically legal sites for each pad of the bus, grouped by connection. */
function getSiteCandidatesByConnection(params: {
  bus: PreparedBus
  rules: DogboneViaSiteGeometryRules
}): Map<ConnectionIndex, ViaSite[]> {
  const candidatesByConnection = new Map<ConnectionIndex, ViaSite[]>()
  for (const candidate of getComponentDogboneViaSiteCandidates(
    [params.bus],
    params.rules,
  )) {
    const sites = candidatesByConnection.get(candidate.connectionIndex)
    if (sites) sites.push(candidate.point)
    else
      candidatesByConnection.set(candidate.connectionIndex, [candidate.point])
  }
  return candidatesByConnection
}

/** Most constrained pads first, then by connection order. */
function compareByCandidateCount(
  connections: { first: PreparedConnection; second: PreparedConnection },
  candidatesByConnection: ReadonlyMap<ConnectionIndex, ViaSite[]>,
): number {
  const { first, second } = connections
  return (
    candidatesByConnection.get(first.connectionIndex)!.length -
      candidatesByConnection.get(second.connectionIndex)!.length ||
    first.connectionIndex - second.connectionIndex
  )
}

function distancePointToSegment(
  point: ViaSite,
  start: ViaSite,
  end: ViaSite,
): number {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const lengthSq = dx * dx + dy * dy
  if (lengthSq <= 1e-18) return Math.hypot(point.x - start.x, point.y - start.y)
  const t = Math.max(
    0,
    Math.min(
      1,
      ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSq,
    ),
  )
  return Math.hypot(point.x - (start.x + t * dx), point.y - (start.y + t * dy))
}

function orientation(a: ViaSite, b: ViaSite, c: ViaSite): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

function segmentsProperlyIntersect(
  a1: ViaSite,
  a2: ViaSite,
  b1: ViaSite,
  b2: ViaSite,
): boolean {
  const o1 = orientation(a1, a2, b1)
  const o2 = orientation(a1, a2, b2)
  const o3 = orientation(b1, b2, a1)
  const o4 = orientation(b1, b2, a2)
  return (
    ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) &&
    ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))
  )
}

function distanceSegmentToSegment(
  a1: ViaSite,
  a2: ViaSite,
  b1: ViaSite,
  b2: ViaSite,
): number {
  if (segmentsProperlyIntersect(a1, a2, b1, b2)) return 0
  return Math.min(
    distancePointToSegment(a1, b1, b2),
    distancePointToSegment(a2, b1, b2),
    distancePointToSegment(b1, a1, a2),
    distancePointToSegment(b2, a1, a2),
  )
}

function dogbonesMayConflict(params: {
  firstIndex: ConnectionIndex
  firstSource: ViaSite
  firstSite: ViaSite
  secondIndex: ConnectionIndex
  secondSource: ViaSite
  secondSite: ViaSite
  rules: DogboneViaSiteGeometryRules
}): boolean {
  const {
    firstIndex,
    firstSource,
    firstSite,
    secondIndex,
    secondSource,
    secondSite,
    rules,
  } = params
  const canShareCopper =
    rules.canShareCopper?.(firstIndex, secondIndex) ?? false
  const requiredHoleSeparation = rules.viaHoleDiameter
    ? rules.viaHoleDiameter + (rules.holeToHoleClearance ?? rules.clearance)
    : 0
  const requiredViaSeparation = canShareCopper
    ? requiredHoleSeparation
    : Math.max(rules.viaDiameter + rules.clearance, requiredHoleSeparation)
  if (
    Math.hypot(firstSite.x - secondSite.x, firstSite.y - secondSite.y) <
    requiredViaSeparation + CONFLICT_MARGIN
  ) {
    return true
  }
  if (canShareCopper) return false
  const requiredViaToTrace =
    rules.viaDiameter / 2 + rules.traceWidth / 2 + rules.clearance
  if (
    distancePointToSegment(firstSite, secondSource, secondSite) <
      requiredViaToTrace + CONFLICT_MARGIN ||
    distancePointToSegment(secondSite, firstSource, firstSite) <
      requiredViaToTrace + CONFLICT_MARGIN
  ) {
    return true
  }
  const requiredTraceSeparation = rules.traceWidth + rules.clearance
  return (
    distanceSegmentToSegment(firstSource, firstSite, secondSource, secondSite) <
    requiredTraceSeparation + CONFLICT_MARGIN
  )
}

/**
 * Sites for the pads of a bus when some of them may get none. Pads without a
 * statically legal site are dropped. The rest get one exact attempt, which
 * keeps the preferred assignment whenever they are jointly satisfiable;
 * otherwise they are placed one at a time, most constrained first, keeping
 * already granted sites fixed when a free site fits and expanding a local
 * unfrozen neighborhood to shift blocking sites before dropping a pad.
 *
 * Returns the sites of the pads that received one; a dropped pad has no entry.
 * The bus is left unchanged. Yields once per pad placed one at a time.
 */
export function* matchSitesLeavingUnassignablePads(params: {
  bus: PreparedBus
  rules: DogboneViaSiteGeometryRules
}): Generator<void, Map<ConnectionIndex, ViaSite>> {
  const { bus, rules } = params
  const candidatesByConnection = getSiteCandidatesByConnection(params)
  const assignable = bus.connections.filter(
    (connection) =>
      (candidatesByConnection.get(connection.connectionIndex)?.length ?? 0) > 0,
  )
  if (assignable.length === 0) return new Map()
  // A pad without a candidate makes the first search fail before it starts,
  // so the pads that have one have not been searched yet. Search them with
  // the same budget as a complete bus. When every pad has a candidate, that
  // search has already run and failed.
  if (assignable.length < bus.connections.length) {
    const assignment = matchComponentDogboneViaSites(
      [{ ...bus, connections: assignable }],
      rules,
    )
    if (assignment && assignment.size === assignable.length) return assignment
  }
  const connectionByIndex = new Map(
    assignable.map((connection) => [connection.connectionIndex, connection]),
  )
  const granted = new Map<ConnectionIndex, ViaSite>()
  const kept: PreparedConnection[] = []
  const ordered = assignable.toSorted((first, second) =>
    compareByCandidateCount({ first, second }, candidatesByConnection),
  )
  const repairMaxSearchStates =
    rules.maximumSearchStates !== undefined
      ? Math.min(rules.maximumSearchStates, REPAIR_MAX_SEARCH_STATES)
      : REPAIR_MAX_SEARCH_STATES

  const getConflictingKept = (
    target: PreparedConnection,
    excluded: ReadonlySet<ConnectionIndex>,
  ): PreparedConnection[] => {
    const targetCandidates =
      candidatesByConnection.get(target.connectionIndex) ?? []
    const conflicting: PreparedConnection[] = []
    for (const placed of kept) {
      if (excluded.has(placed.connectionIndex)) continue
      const placedSite = granted.get(placed.connectionIndex)!
      if (
        targetCandidates.some((site) =>
          dogbonesMayConflict({
            firstIndex: target.connectionIndex,
            firstSource: target.sourcePoint,
            firstSite: site,
            secondIndex: placed.connectionIndex,
            secondSource: placed.sourcePoint,
            secondSite: placedSite,
            rules,
          }),
        )
      ) {
        conflicting.push(placed)
      }
    }
    return conflicting
  }

  for (const connection of ordered) {
    // Only placed pads whose granted dogbone can conflict with this pad's
    // candidates constrain it; every other granted site is already clear.
    const directFixed = getConflictingKept(connection, new Set())
    const directFixedMap = new Map(
      directFixed.map((placed) => [
        placed.connectionIndex,
        granted.get(placed.connectionIndex)!,
      ]),
    )
    const extended = matchComponentDogboneViaSites(
      [{ ...bus, connections: [...directFixed, connection] }],
      { ...rules, fixedViaPointsByConnectionIndex: directFixedMap },
    )
    const site = extended?.get(connection.connectionIndex)
    if (site && extended?.size === directFixed.length + 1) {
      granted.set(connection.connectionIndex, site)
      kept.push(connection)
      yield
      continue
    }

    // Earlier greedy choices may occupy this pad's only viable sites even when
    // shifting a local chain of blocking pads makes room for both.
    const unfrozen = new Set<ConnectionIndex>([connection.connectionIndex])
    let frontier: PreparedConnection[] = [connection]
    while (frontier.length > 0 && unfrozen.size < MAX_REPAIR_NEIGHBORHOOD) {
      const nextFrontier: PreparedConnection[] = []
      for (const candidate of frontier) {
        for (const placed of getConflictingKept(candidate, unfrozen)) {
          if (unfrozen.size >= MAX_REPAIR_NEIGHBORHOOD) break
          unfrozen.add(placed.connectionIndex)
          nextFrontier.push(placed)
        }
        if (unfrozen.size >= MAX_REPAIR_NEIGHBORHOOD) break
      }
      if (nextFrontier.length === 0) break

      const boundaryFixed = new Map<ConnectionIndex, PreparedConnection>()
      for (const index of unfrozen) {
        const member = connectionByIndex.get(index)!
        for (const placed of getConflictingKept(member, unfrozen)) {
          boundaryFixed.set(placed.connectionIndex, placed)
        }
      }
      const trialConnections = [
        ...[...unfrozen].map((index) => connectionByIndex.get(index)!),
        ...boundaryFixed.values(),
      ]
      const fixedMap = new Map(
        [...boundaryFixed.keys()].map((index) => [index, granted.get(index)!]),
      )
      const preferredMap = new Map<ConnectionIndex, ViaSite>()
      for (const index of unfrozen) {
        const previous = granted.get(index)
        if (previous) preferredMap.set(index, previous)
      }
      const repaired = matchComponentDogboneViaSites(
        [{ ...bus, connections: trialConnections }],
        {
          ...rules,
          fixedViaPointsByConnectionIndex: fixedMap,
          preferredViaPointsByConnectionIndex: preferredMap,
          maximumSearchStates: repairMaxSearchStates,
        },
      )
      if (repaired && repaired.size === trialConnections.length) {
        for (const index of unfrozen) {
          granted.set(index, repaired.get(index)!)
        }
        kept.push(connection)
        break
      }
      frontier = nextFrontier
    }
    yield
  }
  return granted
}
