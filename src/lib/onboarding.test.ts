import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import { placeCard, TOUR_STEPS, tourStepsFor } from "./onboarding";

describe("app tour", () => {
  it("shows each role only the features it can use", () => {
    const ids = (role: Parameters<typeof tourStepsFor>[0]) => tourStepsFor(role).map((s) => s.id);
    expect(ids("owner")).toEqual(TOUR_STEPS.map((s) => s.id));
    expect(ids("admin")).toEqual(ids("owner"));
    expect(ids("agent")).toContain("connect");
    for (const id of ["ai", "protection", "team"]) expect(ids("agent")).not.toContain(id);
    expect(ids("viewer")).toEqual(["dashboard", "inbox", "numberFilter", "contacts", "appearance", "help"]);
  });

  it("has a title and text for every step", () => {
    for (const { id } of TOUR_STEPS) {
      expect(en.Onboarding.tour.steps[id].title).toBeTruthy();
      expect(en.Onboarding.tour.steps[id].text).toBeTruthy();
    }
  });

  it("keeps the card on screen and off the highlighted box", () => {
    const card = { width: 320, height: 200 };
    const view = { width: 1280, height: 800 };
    expect(placeCard({ top: 100, left: 10, width: 220, height: 36 }, card, view)).toEqual({ top: 100, left: 246 });
    expect(placeCard({ top: 10, left: 1200, width: 60, height: 36 }, card, view)).toEqual({ top: 16, left: 864 });
    expect(placeCard(null, card, view)).toEqual({ top: 584, left: 480 });
    const phone = { width: 375, height: 700 };
    expect(placeCard({ top: 60, left: 16, width: 340, height: 40 }, card, phone)).toEqual({ top: 116, left: 16 });
    expect(placeCard({ top: 600, left: 16, width: 340, height: 40 }, card, phone)).toEqual({ top: 384, left: 16 });
    expect(placeCard({ top: 60, left: 16, width: 340, height: 600 }, card, phone)).toEqual({ top: 484, left: 16 });
  });
});
