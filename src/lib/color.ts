/** Small colour helpers for the accent colour wheel. */

export interface Hsv {
  /** 0–360, clockwise from red. */
  h: number;
  /** 0–1 */
  s: number;
  /** 0–1 */
  v: number;
}

/** "#F80", "ff8400" → "#ff8400"; anything else → null. */
export function parseHex(input: string): string | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(input.trim());
  if (!m) return null;
  const hex = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  return `#${hex.toLowerCase()}`;
}

export function hsvToHex({ h, s, v }: Hsv): string {
  const channel = (n: number) => {
    const k = (n + h / 60) % 6;
    const c = v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
    return Math.round(c * 255).toString(16).padStart(2, "0");
  };
  return `#${channel(5)}${channel(3)}${channel(1)}`;
}

/** `hex` must be a "#rrggbb" string (see parseHex). */
export function hexToHsv(hex: string): Hsv {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d + 6) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
  }
  return { h: h * 60, s: max === 0 ? 0 : d / max, v: max };
}

/** Point on the wheel (offset from its centre) → hue and saturation. */
export function wheelToHueSat(dx: number, dy: number, radius: number): { h: number; s: number } {
  const h = (Math.atan2(dx, -dy) * 180) / Math.PI;
  return { h: (h + 360) % 360, s: Math.min(1, Math.hypot(dx, dy) / radius) };
}
