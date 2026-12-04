import type { DogboneViaSiteGeometryRules } from "@tscircuit/fanout-solver"

export type OutlinePoint = { x: number; y: number }

const EPSILON = 1e-9

export function pointToSegmentDistance(
  point: OutlinePoint,
  start: OutlinePoint,
  end: OutlinePoint,
): number {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const lenSq = dx * dx + dy * dy
  if (lenSq <= EPSILON * EPSILON) {
    return Math.hypot(point.x - start.x, point.y - start.y)
  }
  const t = Math.max(
    0,
    Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lenSq),
  )
  return Math.hypot(point.x - (start.x + t * dx), point.y - (start.y + t * dy))
}

export function isPointInPolygon(
  point: OutlinePoint,
  outline: readonly OutlinePoint[],
): boolean {
  if (outline.length < 3) return false
  let inside = false
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const pi = outline[i]!
    const pj = outline[j]!
    if (pointToSegmentDistance(point, pj, pi) <= EPSILON) {
      return true
    }
    const intersects =
      pi.y > point.y !== pj.y > point.y &&
      point.x < ((pj.x - pi.x) * (point.y - pi.y)) / (pj.y - pi.y) + pi.x
    if (intersects) inside = !inside
  }
  return inside
}

export function isPointInsideBoardOutlineWithMargin(
  point: OutlinePoint,
  outline: readonly OutlinePoint[],
  margin: number,
): boolean {
  if (outline.length < 3) return true
  if (!isPointInPolygon(point, outline)) return false
  for (let i = 0; i < outline.length; i++) {
    const start = outline[i]!
    const end = outline[(i + 1) % outline.length]!
    if (pointToSegmentDistance(point, start, end) < margin - EPSILON) {
      return false
    }
  }
  return true
}

export function getBoardOutlineBlockingSegments(params: {
  outline: readonly OutlinePoint[]
  clearance: number
  boardEdgeClearance: number
}): NonNullable<DogboneViaSiteGeometryRules["blockingSegments"]>[number][] {
  const { outline, clearance, boardEdgeClearance } = params
  if (outline.length < 3) return []
  const extraHalfWidth = Math.max(0, boardEdgeClearance - clearance)
  const segments: NonNullable<
    DogboneViaSiteGeometryRules["blockingSegments"]
  >[number][] = []
  for (let i = 0; i < outline.length; i++) {
    segments.push({
      connectionIndex: -1_000_000 - i,
      segment: {
        start: outline[i]!,
        end: outline[(i + 1) % outline.length]!,
        width: extraHalfWidth * 2,
        layer: "__board_outline__",
      },
    })
  }
  return segments
}

export function getExteriorOutlineCandidateBlockingVias(params: {
  candidates: readonly { point: OutlinePoint }[]
  outline: readonly OutlinePoint[]
}): NonNullable<DogboneViaSiteGeometryRules["blockingVias"]>[number][] {
  const { candidates, outline } = params
  if (outline.length < 3) return []
  const blockers: NonNullable<
    DogboneViaSiteGeometryRules["blockingVias"]
  >[number][] = []
  const seen = new Set<string>()
  for (const candidate of candidates) {
    if (isPointInPolygon(candidate.point, outline)) continue
    const key = `${Math.round(candidate.point.x * 1e6)},${Math.round(candidate.point.y * 1e6)}`
    if (seen.has(key)) continue
    seen.add(key)
    blockers.push({
      connectionIndex: -2_000_000 - blockers.length,
      center: candidate.point,
      diameter: 0,
      spanLayers: [],
    })
  }
  return blockers
}
