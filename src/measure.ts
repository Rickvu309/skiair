import type { Measure, Value } from "./types.ts"

export const outside = (measure: Measure, value: Value): number[] =>
  (typeof value === "number" ? [value] : value).flatMap((each, index) =>
    (measure.min !== undefined && each < measure.min) || (measure.max !== undefined && each > measure.max) ? [index] : [],
  )
