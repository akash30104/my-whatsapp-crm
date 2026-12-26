import { hasMinRole, type AccountRole } from "@/lib/auth/roles";

/**
 * The app walkthrough. Each step opens a page and points at the first
 * visible element whose `data-tour` is in `targets` (texts live in the
 * "Onboarding.tour" messages under the step id).
 */
export interface TourStep {
  id: string;
  href: string;
  targets: string[];
  /** Lowest role that sees the step. Default: everyone. */
  min?: AccountRole;
}

export const TOUR_STEPS = [
  { id: "dashboard", href: "/dashboard", targets: ["nav-dashboard"] },
  { id: "connect", href: "/settings?tab=whatsapp", targets: ["link-number", "nav-settings"], min: "agent" },
  { id: "inbox", href: "/inbox", targets: ["nav-inbox"] },
  { id: "numberFilter", href: "/inbox", targets: ["number-filter", "nav-inbox"] },
  { id: "contacts", href: "/contacts", targets: ["nav-contacts"] },
  { id: "bulk", href: "/broadcasts", targets: ["bulk-message", "nav-broadcasts"], min: "agent" },
  { id: "reminders", href: "/reminders", targets: ["nav-reminders"], min: "agent" },
  { id: "ai", href: "/agents", targets: ["nav-agents"], min: "admin" },
  { id: "protection", href: "/protection", targets: ["nav-protection"], min: "admin" },
  { id: "team", href: "/settings?tab=members", targets: ["invite-member", "nav-settings"], min: "admin" },
  { id: "appearance", href: "/settings?tab=appearance", targets: ["color-wheel", "nav-settings"] },
  { id: "help", href: "/dashboard", targets: ["page-help"] },
] as const satisfies readonly TourStep[];

export type TourStepId = (typeof TOUR_STEPS)[number]["id"];

export function tourStepsFor(role: AccountRole): (TourStep & { id: TourStepId })[] {
  return (TOUR_STEPS as readonly (TourStep & { id: TourStepId })[]).filter(
    (step) => !step.min || hasMinRole(role, step.min),
  );
}

/** Welcome screen already shown to this user on this device? */
export const welcomeSeenKey = (userId: string) => `wacrm.welcome.v1:${userId}`;

/** Help pop-ups already opened on this device (JSON array of tip ids). */
export const TIPS_SEEN_KEY = "wacrm.tips-seen";

export interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

/**
 * Where the tour card goes: right of the highlighted box, else left,
 * below or above it; always fully on screen. Without a box it sits at
 * the bottom centre so the page stays visible.
 */
export function placeCard(
  target: Box | null,
  card: { width: number; height: number },
  view: { width: number; height: number },
  gap = 16,
): { top: number; left: number } {
  const clamp = (n: number, size: number, max: number) => Math.max(gap, Math.min(n, max - size - gap));
  if (!target) {
    return {
      top: clamp(Infinity, card.height, view.height),
      left: clamp((view.width - card.width) / 2, card.width, view.width),
    };
  }
  const right = target.left + target.width;
  const bottom = target.top + target.height;
  const beside = { top: clamp(target.top, card.height, view.height) };
  const stacked = { left: clamp(target.left, card.width, view.width) };
  if (right + gap * 2 + card.width <= view.width) return { ...beside, left: right + gap };
  if (target.left - gap * 2 - card.width >= 0) return { ...beside, left: target.left - gap - card.width };
  if (bottom + gap * 2 + card.height <= view.height) return { ...stacked, top: bottom + gap };
  if (target.top - gap * 2 - card.height >= 0) return { ...stacked, top: target.top - gap - card.height };
  return { ...stacked, top: clamp(Infinity, card.height, view.height) };
}
