import type { Obstacle, SimpleRouteBounds } from "./types"

export function getBoardEdgeObstacles(opts: {
  bounds: SimpleRouteBounds
  boardEdgeClearance: number
  siteClearance: number
}): Obstacle[] {
  const { bounds, boardEdgeClearance, siteClearance } = opts
  const shift = boardEdgeClearance - siteClearance
  const wallSpan =
    Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY, 1) * 4 +
    Math.abs(shift) * 4 +
    10
  const midX = (bounds.minX + bounds.maxX) / 2
  const midY = (bounds.minY + bounds.maxY) / 2
  return [
    {
      type: "rect",
      layers: [],
      center: { x: bounds.minX + shift - wallSpan / 2, y: midY },
      width: wallSpan,
      height: wallSpan * 2,
      connectedTo: [],
    },
    {
      type: "rect",
      layers: [],
      center: { x: bounds.maxX - shift + wallSpan / 2, y: midY },
      width: wallSpan,
      height: wallSpan * 2,
      connectedTo: [],
    },
    {
      type: "rect",
      layers: [],
      center: { x: midX, y: bounds.minY + shift - wallSpan / 2 },
      width: wallSpan * 2,
      height: wallSpan,
      connectedTo: [],
    },
    {
      type: "rect",
      layers: [],
      center: { x: midX, y: bounds.maxY - shift + wallSpan / 2 },
      width: wallSpan * 2,
      height: wallSpan,
      connectedTo: [],
    },
  ]
}
