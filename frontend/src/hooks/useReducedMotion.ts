"use client";

import { useSyncExternalStore } from "react";

const query = "(prefers-reduced-motion: reduce)";
let media: MediaQueryList | undefined;

function preference() {
  return (media ??= window.matchMedia(query));
}

function subscribe(onChange: () => void) {
  const mediaQuery = preference();
  mediaQuery.addEventListener("change", onChange);
  return () => mediaQuery.removeEventListener("change", onChange);
}

// The server and the first client render must agree, even when the user's
// motion preference changes which elements are present in the page.
export function useReducedMotion() {
  return useSyncExternalStore(subscribe, () => preference().matches, () => false);
}
