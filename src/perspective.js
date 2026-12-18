export const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function quadSize([a, b, c, d]) {
  return { width: (distance(a, b) + distance(d, c)) / 2, height: (distance(a, d) + distance(b, c)) / 2 };
}

export function validQuad(points, width, height, minWidth = 24, minHeight = 7) {
  if (points.length !== 4 || !points.every(({ x, y }) => x >= 0 && x <= width && y >= 0 && y <= height)) return false;
  const edges = points.map((p, i) => ({ x: points[(i + 1) % 4].x - p.x, y: points[(i + 1) % 4].y - p.y }));
  const lengths = edges.map(({ x, y }) => Math.hypot(x, y));
  if (lengths.some((length, i) => length < (i % 2 ? minHeight : minWidth))) return false;
  return edges.every(({ x, y }, i) => {
    const j = (i + 1) % 4;
    return (x * edges[j].y - y * edges[j].x) / (lengths[i] * lengths[j]) > 0.12;
  });
}

// Maps a unit rectangle to top-left, top-right, bottom-right, bottom-left.
export function rectangleToQuad([a, b, c, d]) {
  const dx = b.x - c.x, dy = b.y - c.y;
  const ex = d.x - c.x, ey = d.y - c.y;
  const sx = a.x - b.x + c.x - d.x, sy = a.y - b.y + c.y - d.y;
  const determinant = dx * ey - ex * dy;
  const g = (sx * ey - ex * sy) / determinant;
  const h = (dx * sy - sx * dy) / determinant;
  return [b.x * (1 + g) - a.x, d.x * (1 + h) - a.x, a.x,
    b.y * (1 + g) - a.y, d.y * (1 + h) - a.y, a.y, g, h, 1];
}

export function inverse([a, b, c, d, e, f, g, h, i]) {
  // The determinant cancels when dividing homogeneous coordinates.
  return [e * i - f * h, c * h - b * i, b * f - c * e,
    f * g - d * i, a * i - c * g, c * d - a * f,
    d * h - e * g, b * g - a * h, a * e - b * d];
}

export function project(matrix, { x, y }) {
  const w = matrix[6] * x + matrix[7] * y + matrix[8];
  return { x: (matrix[0] * x + matrix[1] * y + matrix[2]) / w, y: (matrix[3] * x + matrix[4] * y + matrix[5]) / w };
}
