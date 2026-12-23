import type { Stroke } from "./layers";

type Point = Stroke["points"][number];

/** Append the part of a stroke that has not yet been painted. */
export function drawStroke(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  from = 0,
) {
  const { points, width, color } = stroke;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (!from && points.length) {
    const [x, y, pressure] = points[0];
    ctx.beginPath();
    ctx.arc(
      x,
      y,
      Math.max(0.5, (width * Math.max(0.1, pressure)) / 2),
      0,
      Math.PI * 2,
    );
    ctx.fill();
  }
  for (let i = Math.max(1, from); i < points.length; i++) {
    const [x1, y1, p1] = points[i - 1];
    const [x2, y2, p2] = points[i];
    ctx.lineWidth = Math.max(0.5, width * Math.max(0.1, (p1 + p2) / 2));
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }
}

/** Render pressure-sensitive strokes in canvas pixel coordinates. */
export function drawStrokes(
  ctx: CanvasRenderingContext2D,
  strokes: Stroke[],
): void {
  for (const stroke of strokes) drawStroke(ctx, stroke);
}

function pointDistance(point: Point, start: Point, end: Point) {
  const dx = end[0] - start[0],
    dy = end[1] - start[1];
  const length = dx * dx + dy * dy;
  const u = length
    ? Math.min(
        1,
        Math.max(
          0,
          ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / length,
        ),
      )
    : 0;
  return (
    (point[0] - start[0] - u * dx) ** 2 + (point[1] - start[1] - u * dy) ** 2
  );
}

function crosses(a: Point, b: Point, c: Point, d: Point) {
  const side = (p: Point, q: Point, m: Point) =>
    (q[0] - p[0]) * (m[1] - p[1]) - (q[1] - p[1]) * (m[0] - p[0]);
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}

export function strokeTouches(
  stroke: Stroke,
  from: Point,
  to: Point,
  radius: number,
) {
  const { points, width } = stroke;
  for (let i = 0; i < points.length; i++) {
    const b = points[i],
      a = points[Math.max(0, i - 1)];
    const cutoff =
      (radius + (width * Math.max(0.1, (a[2] + b[2]) / 2)) / 2) ** 2;
    if (
      pointDistance(a, from, to) <= cutoff ||
      pointDistance(b, from, to) <= cutoff ||
      pointDistance(from, a, b) <= cutoff ||
      pointDistance(to, a, b) <= cutoff ||
      crosses(a, b, from, to)
    )
      return true;
  }
  return false;
}
