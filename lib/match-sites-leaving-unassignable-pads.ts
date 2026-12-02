import {
  type DogboneViaSiteGeometryRules,
  getComponentDogboneViaSiteCandidates,
  matchComponentDogboneViaSites,
  type PreparedBus,
} from "@tscircuit/fanout-solver"

type ConnectionIndex = number
type ViaSite = { x: number; y: number }
type PreparedConnection = PreparedBus["connections"][number]

/** How many statically legal sites each pad of the bus has, by connection. */
function countSiteCandidates(params: {
  bus: PreparedBus
  rules: DogboneViaSiteGeometryRules
}): Map<ConnectionIndex, number> {
  const candidateCounts = new Map<ConnectionIndex, number>()
  for (const candidate of getComponentDogboneViaSiteCandidates(
    [params.bus],
    params.rules,
  )) {
    candidateCounts.set(
      candidate.connectionIndex,
      (candidateCounts.get(candidate.connectionIndex) ?? 0) + 1,
    )
  }
  return candidateCounts
}

/** Most constrained pads first, then by connection order. */
function compareByCandidateCount(
  connections: { first: PreparedConnection; second: PreparedConnection },
  candidateCounts: ReadonlyMap<ConnectionIndex, number>,
): number {
  const { first, second } = connections
  return (
    candidateCounts.get(first.connectionIndex)! -
      candidateCounts.get(second.connectionIndex)! ||
    first.connectionIndex - second.connectionIndex
  )
}

/**
 * Sites for the pads of a bus when some of them may get none. Pads without a
 * statically legal site are dropped. The rest get one exact attempt, which
 * keeps the preferred assignment whenever they are jointly satisfiable;
 * otherwise they are placed one at a time, most constrained first, each clear
 * of every site already granted, and a pad that no longer fits is dropped too.
 *
 * Returns the sites of the pads that received one; a dropped pad has no entry.
 * The bus is left unchanged. Yields once per pad placed one at a time.
 */
export function* matchSitesLeavingUnassignablePads(params: {
  bus: PreparedBus
  rules: DogboneViaSiteGeometryRules
}): Generator<void, Map<ConnectionIndex, ViaSite>> {
  const { bus, rules } = params
  const candidateCounts = countSiteCandidates(params)
  const assignable = bus.connections.filter(
    (connection) => (candidateCounts.get(connection.connectionIndex) ?? 0) > 0,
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
  const granted = new Map<ConnectionIndex, ViaSite>()
  const kept: PreparedConnection[] = []
  const ordered = assignable.toSorted((first, second) =>
    compareByCandidateCount({ first, second }, candidateCounts),
  )
  for (const connection of ordered) {
    // Every granted site is fixed, so this search only branches over the
    // candidate sites of this one pad and needs no tighter budget.
    const extended = matchComponentDogboneViaSites(
      [{ ...bus, connections: [...kept, connection] }],
      { ...rules, fixedViaPointsByConnectionIndex: granted },
    )
    const site = extended?.get(connection.connectionIndex)
    if (site && extended?.size === kept.length + 1) {
      granted.set(connection.connectionIndex, site)
      kept.push(connection)
    }
    yield
  }
  return granted
}
