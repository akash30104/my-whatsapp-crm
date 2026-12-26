"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";

import type { AccountRole } from "@/lib/auth/roles";
import { tourStepsFor, welcomeSeenKey } from "@/lib/onboarding";
import { Tour } from "./tour";
import { WelcomeDialog } from "./welcome-dialog";

const StartTourContext = createContext<(() => void) | null>(null);

/** Starts the app tour, or null where the tour is not available. */
export const useStartTour = () => useContext(StartTourContext);

function hasSeenWelcome(userId: string): boolean {
  try {
    return localStorage.getItem(welcomeSeenKey(userId)) !== null;
  } catch {
    // Storage blocked: we could never remember "seen", so don't nag.
    return true;
  }
}

/** Shows the welcome screen once per user and device, and runs the tour. */
export function OnboardingProvider({
  userId,
  role,
  name,
  children,
}: {
  userId: string;
  /** Null until the account has loaded. */
  role: AccountRole | null;
  name: string | null;
  children: ReactNode;
}) {
  const router = useRouter();
  const [welcomeDone, setWelcomeDone] = useState(() => hasSeenWelcome(userId));
  const [touring, setTouring] = useState(false);

  const steps = useMemo(() => (role ? tourStepsFor(role) : []), [role]);
  const startTour = useCallback(() => setTouring(true), []);

  function closeWelcome() {
    setWelcomeDone(true);
    try {
      localStorage.setItem(welcomeSeenKey(userId), new Date().toISOString());
    } catch {
      // Same as hasSeenWelcome.
    }
  }

  return (
    <StartTourContext.Provider value={role ? startTour : null}>
      {children}
      {role && !welcomeDone && (
        <WelcomeDialog
          role={role}
          name={name}
          onClose={closeWelcome}
          onStartTour={() => {
            closeWelcome();
            startTour();
          }}
        />
      )}
      {role && touring && (
        <Tour steps={steps} onNavigate={(href) => router.push(href)} onClose={() => setTouring(false)} />
      )}
    </StartTourContext.Provider>
  );
}
