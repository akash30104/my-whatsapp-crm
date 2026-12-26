import { describe, expect, it } from "vitest";
import { hexToHsv, hsvToHex, parseHex, wheelToHueSat } from "./color";

describe("colour helpers", () => {
  it("parses hex codes and rejects anything else", () => {
    expect(parseHex(" FF8400 ")).toBe("#ff8400");
    expect(parseHex("#f80")).toBe("#ff8800");
    for (const bad of ["", "#ff84", "red", "#ff8400;}"]) expect(parseHex(bad)).toBeNull();
  });

  it("round-trips hex through HSV", () => {
    for (const hex of ["#ff8400", "#2d673b", "#000000", "#ffffff", "#7c3aed", "#0000ff", "#ff0080"]) {
      expect(hsvToHex(hexToHsv(hex))).toBe(hex);
    }
  });

  it("maps wheel points clockwise from red at the top", () => {
    expect(wheelToHueSat(0, -50, 100)).toEqual({ h: 0, s: 0.5 });
    expect(wheelToHueSat(100, 0, 100).h).toBeCloseTo(90);
    expect(wheelToHueSat(-300, 0, 100)).toEqual({ h: 270, s: 1 });
  });
});
