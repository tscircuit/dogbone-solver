import type { Obstacle } from "./types"

export function isComponentSmtPad(obstacle: Obstacle, layer?: string): boolean {
  return Boolean(
    obstacle.componentId &&
      !obstacle.isCopperPour &&
      !obstacle.isNonPlatedHole &&
      !obstacle.isFanoutSourceKeepout &&
      (layer === undefined || obstacle.layers.includes(layer)),
  )
}
