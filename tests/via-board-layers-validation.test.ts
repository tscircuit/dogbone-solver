import { expect, test } from "bun:test"
import { layer_ref } from "circuit-json"
import { DogboneFanoutSolver } from "../lib"
import { getViaBoardLayers } from "../lib/get-via-board-layers"
import { smallGrid } from "./fixtures/small-grid"

test("getViaBoardLayers validates integer circuit-json stackups and rejects invalid layerCount", () => {
  expect(getViaBoardLayers(1)).toEqual(["top"])
  expect(getViaBoardLayers(2)).toEqual(["top", "bottom"])
  expect(getViaBoardLayers(10)).toHaveLength(10)
  for (const layer of getViaBoardLayers(10)) {
    expect(layer_ref.safeParse(layer).success).toBe(true)
  }

  for (const invalidCount of [
    0,
    -2,
    2.5,
    12,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ]) {
    expect(() => getViaBoardLayers(invalidCount)).toThrow(
      "Board layerCount must be an integer between 1 and 10",
    )

    const fixture = smallGrid()
    fixture.fanoutRoutingLayers = undefined
    fixture.input.layerCount = invalidCount
    const solver = new DogboneFanoutSolver(fixture)
    solver.solve()
    expect(solver.solved).toBe(false)
    expect(solver.failed).toBe(true)
    expect(solver.error).toContain(
      "Board layerCount must be an integer between 1 and 10",
    )
  }
})
