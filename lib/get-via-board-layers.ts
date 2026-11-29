import { layer_ref, type LayerRef } from "circuit-json"
export function getViaBoardLayers(layerCount: number): LayerRef[] {
  if (!Number.isInteger(layerCount) || layerCount < 1 || layerCount > 10) {
    throw new Error("Board layerCount must be an integer between 1 and 10")
  }
  if (layerCount === 1) return ["top"]
  return [
    "top",
    ...Array.from({ length: layerCount - 2 }, (_, index) =>
      layer_ref.parse(`inner${index + 1}`),
    ),
    "bottom",
  ]
}
