export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function squarify<T>(items: { value: number; data: T }[], bounds: Rect): (Rect & { data: T })[] {
  const out: (Rect & { data: T })[] = [];
  const total = items.reduce((s, i) => s + i.value, 0);
  if (total <= 0 || bounds.w <= 0 || bounds.h <= 0) return out;
  let { x, y, w, h } = bounds;
  const scale = (w * h) / total;
  const nodes = items.map((i) => ({ data: i.data, area: i.value * scale }));

  const worst = (row: { area: number }[], side: number) => {
    let s = 0;
    let mx = -Infinity;
    let mn = Infinity;
    for (const r of row) {
      s += r.area;
      if (r.area > mx) mx = r.area;
      if (r.area < mn) mn = r.area;
    }
    return Math.max((side * side * mx) / (s * s), (s * s) / (side * side * mn));
  };

  let row: typeof nodes = [];
  const layoutRow = () => {
    const s = row.reduce((a, r) => a + r.area, 0);
    if (w >= h) {
      const cw = s / h;
      let cy = y;
      for (const n of row) {
        const nh = n.area / cw;
        out.push({ x, y: cy, w: cw, h: nh, data: n.data });
        cy += nh;
      }
      x += cw;
      w -= cw;
    } else {
      const rh = s / w;
      let cx = x;
      for (const n of row) {
        const nw = n.area / rh;
        out.push({ x: cx, y, w: nw, h: rh, data: n.data });
        cx += nw;
      }
      y += rh;
      h -= rh;
    }
    row = [];
  };

  let i = 0;
  while (i < nodes.length) {
    const side = Math.min(w, h);
    const node = nodes[i];
    if (row.length === 0 || worst([...row, node], side) <= worst(row, side)) {
      row.push(node);
      i++;
    } else {
      layoutRow();
    }
  }
  if (row.length) layoutRow();
  return out;
}
