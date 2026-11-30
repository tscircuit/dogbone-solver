import {
  type DogboneViaSiteGeometryRules,
  getComponentDogboneViaSiteCandidates,
  matchComponentDogboneViaSites,
  type PreparedBus,
} from "@tscircuit/fanout-solver"

type ConnectionIndex = number
type ViaSite = { x: number; y: number }
type PreparedConnection = PreparedBus["connections"][number]

/**
 * Search states per pad for the one exact attempt over the assignable pads.
 * The full search over every pad (fanout-solver's default, 100,000 states)
 * has already failed when this runs, so the retry is kept linear in the pad
 * count: a hopeless bus stays cheap, and on the H616 board the retry placed
 * both DDR packages (24 and 32 pads) within it.
 */
const EXACT_ATTEMPT_SEARCH_STATES_PER_PAD = 20
/**
 * Search states for placing one more pad beside the sites already granted.
 * Every other site is fixed then, so the search only walks that pad's own
 * handful of candidate sites; 64 states covers them with room to spare.
 */
const SINGLE_PAD_SEARCH_STATES = 64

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
 * statically legal site are dropped. The rest get one bounded exact attempt,
 * which keeps the preferred assignment whenever they are jointly
 * satisfiable; otherwise they are placed one at a time, most constrained
 * first, each clear of every site already granted, and a pad that no longer
 * fits is dropped too.
 *
 * Narrows `bus.connections` to the pads that received a site and returns
 * those sites. Yields once per pad placed one at a time.
 */
export function* matchSitesLeavingUnassignablePads(params: {
  bus: PreparedBus
  rules: DogboneViaSiteGeometryRules
}): Generator<void, Map<ConnectionIndex, ViaSite>> {
  const { bus, rules } = params
  const requested = bus.connections
  const candidateCounts = countSiteCandidates(params)
  const assignable = requested.filter(
    (connection) => (candidateCounts.get(connection.connectionIndex) ?? 0) > 0,
  )
  bus.connections = assignable
  if (assignable.length === 0) return new Map()
  if (assignable.length < requested.length) {
    const assignment = matchComponentDogboneViaSites([bus], {
      ...rules,
      maximumSearchStates:
        EXACT_ATTEMPT_SEARCH_STATES_PER_PAD * assignable.length,
    })
    if (assignment && assignment.size === assignable.length) return assignment
  }
  const granted = new Map<ConnectionIndex, ViaSite>()
  const kept: PreparedConnection[] = []
  const ordered = assignable.toSorted((first, second) =>
    compareByCandidateCount({ first, second }, candidateCounts),
  )
  for (const connection of ordered) {
    bus.connections = [...kept, connection]
    const extended = matchComponentDogboneViaSites([bus], {
      ...rules,
      fixedViaPointsByConnectionIndex: granted,
      maximumSearchStates: SINGLE_PAD_SEARCH_STATES,
    })
    const site = extended?.get(connection.connectionIndex)
    if (site && extended?.size === kept.length + 1) {
      granted.set(connection.connectionIndex, site)
      kept.push(connection)
    }
    yield
  }
  bus.connections = kept
  return granted
}
