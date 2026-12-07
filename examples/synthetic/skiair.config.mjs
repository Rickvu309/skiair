const units = Array.from({ length: 1500 }, (_, index) => ({ id: `synthetic/${String(index).padStart(4, "0")}` }))

const layers = (seed, look) =>
  Array.from({ length: 160 }, (_, index) => ({
    id: `layer-${index}`,
    box: { x: (seed * 7 + index * 13) % 1920, y: (seed * 11 + index * 5) % 1080, width: 120 + (index % 40), height: 48 },
    fill: look === "dark" ? "#1e293b" : "#f8fafc",
    text: { content: `Label ${seed}.${index}`, size: 14 + (index % 6), weight: 400 + (index % 3) * 100 },
  }))

export default {
  adapter: {
    units: () => units,
    looks: () => [{ id: "light" }, { id: "dark" }],
    draw: (unit, look) => ({ data: { unit: unit.id, layers: layers(Number(unit.id.slice(-4)), look.id) } }),
  },
}
