"use client";

import { useEffect, useState } from "react";

export interface OpsSettingsState {
  defaultLocality: string;
  mapViewMode: "3d" | "2d";
  reducedMotion: boolean;
  showMapLabels: boolean;
  showRoutesByDefault: boolean;
  enableIncidentAlerts: boolean;
  defaultPlaybackSpeed: 1 | 5 | 15 | 40;
}

export const DEFAULT_OPS_SETTINGS: OpsSettingsState = {
  defaultLocality: "All locations",
  mapViewMode: "3d",
  reducedMotion: false,
  showMapLabels: true,
  showRoutesByDefault: true,
  enableIncidentAlerts: true,
  defaultPlaybackSpeed: 5,
};

const STORAGE_KEY = "pulse_ops_settings_v1";

export function useOpsSettings() {
  const [settings, setSettings] =
    useState<OpsSettingsState>(DEFAULT_OPS_SETTINGS);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      const mediaReduce = window.matchMedia(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<OpsSettingsState>;
        setSettings({
          ...DEFAULT_OPS_SETTINGS,
          ...parsed,
          reducedMotion: parsed.reducedMotion ?? mediaReduce,
        });
      } else if (mediaReduce) {
        setSettings((prev) => ({ ...prev, reducedMotion: true }));
      }
    } catch {
      // Ignore storage failures
    } finally {
      setHydrated(true);
    }
  }, []);

  const updateSetting = <K extends keyof OpsSettingsState>(
    key: K,
    value: OpsSettingsState[K],
  ) => {
    setSettings((prev) => {
      const next = { ...prev, [key]: value };
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage failures
      }
      return next;
    });
  };

  const resetSettings = () => {
    setSettings(DEFAULT_OPS_SETTINGS);
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage failures
    }
  };

  return { settings, hydrated, updateSetting, resetSettings };
}
