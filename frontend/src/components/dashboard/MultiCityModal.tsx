"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  CheckCircle2,
  Globe2,
  MapPin,
  RefreshCw,
  Upload,
  WifiOff,
  X,
} from "lucide-react";
import { cn } from "@/lib";
import { pulseApi } from "@/services/api";
import type { CityConfigItem } from "@/types";

const RF_EASE = [0.22, 1, 0.36, 1] as const;

export const FALLBACK_CITY_PRESETS: CityConfigItem[] = [
  {
    city_id: "blr-se",
    display_name: "SE Bengaluru",
    center_lat: 12.9279,
    center_lon: 77.6271,
    circuity_factor: 1.32,
    timezone: "Asia/Kolkata",
    h3_resolution: 8,
    is_preset: true,
    stores: [
      { store_id: 0, code: "DS-1", name: "Koramangala 4th Block", lat: 12.9352, lon: 77.6245 },
      { store_id: 1, code: "DS-2", name: "HSR Layout Sector 2", lat: 12.9116, lon: 77.6474 },
      { store_id: 2, code: "DS-3", name: "Indiranagar 100ft Rd", lat: 12.9719, lon: 77.6412 },
      { store_id: 3, code: "DS-4", name: "BTM Layout 2nd Stage", lat: 12.9166, lon: 77.6101 },
      { store_id: 4, code: "DS-5", name: "Bellandur Sarjapur Rd", lat: 12.9255, lon: 77.6762 },
    ],
  },
  {
    city_id: "bom-bandra",
    display_name: "Mumbai",
    center_lat: 19.033,
    center_lon: 72.8355,
    circuity_factor: 1.38,
    timezone: "Asia/Kolkata",
    h3_resolution: 8,
    is_preset: true,
    stores: [
      { store_id: 0, code: "DS-1", name: "Bandra West Pali Hill", lat: 19.0607, lon: 72.8295 },
      { store_id: 1, code: "DS-2", name: "Lower Parel Phoenix", lat: 18.9953, lon: 72.8258 },
      { store_id: 2, code: "DS-3", name: "Worli Sea Face", lat: 19.0178, lon: 72.8172 },
      { store_id: 3, code: "DS-4", name: "Dadar East Shivaji Park", lat: 19.027, lon: 72.8424 },
      { store_id: 4, code: "DS-5", name: "Mahim Causeway", lat: 19.0434, lon: 72.8409 },
    ],
  },
  {
    city_id: "del-gurugram",
    display_name: "Gurugram",
    center_lat: 28.4595,
    center_lon: 77.0266,
    circuity_factor: 1.29,
    timezone: "Asia/Kolkata",
    h3_resolution: 8,
    is_preset: true,
    stores: [
      { store_id: 0, code: "DS-1", name: "CyberHub DLF Phase 2", lat: 28.4946, lon: 77.089 },
      { store_id: 1, code: "DS-2", name: "Sector 29 Galleria", lat: 28.4673, lon: 77.0631 },
      { store_id: 2, code: "DS-3", name: "Golf Course Rd Sec 54", lat: 28.4414, lon: 77.1056 },
      { store_id: 3, code: "DS-4", name: "Sohna Road Sec 48", lat: 28.4192, lon: 77.0398 },
      { store_id: 4, code: "DS-5", name: "MG Road Sushant Lok", lat: 28.4743, lon: 77.0797 },
    ],
  },
  {
    city_id: "hyd-hitec",
    display_name: "Hyderabad",
    center_lat: 17.4435,
    center_lon: 78.3772,
    circuity_factor: 1.31,
    timezone: "Asia/Kolkata",
    h3_resolution: 8,
    is_preset: true,
    stores: [
      { store_id: 0, code: "DS-1", name: "HITEC City Madhapur", lat: 17.4483, lon: 78.3915 },
      { store_id: 1, code: "DS-2", name: "Gachibowli Financial Dist", lat: 17.4239, lon: 78.3489 },
      { store_id: 2, code: "DS-3", name: "Kondapur Botanical Rd", lat: 17.4622, lon: 78.3568 },
      { store_id: 3, code: "DS-4", name: "Jubilee Hills Checkpost", lat: 17.4319, lon: 78.407 },
      { store_id: 4, code: "DS-5", name: "Banjara Hills Rd 12", lat: 17.4156, lon: 78.4347 },
    ],
  },
];

export const DEFAULT_CITY_PRESET: CityConfigItem = FALLBACK_CITY_PRESETS[0];

function mergeCities(remote: CityConfigItem[]): CityConfigItem[] {
  const byId = new Map<string, CityConfigItem>();
  for (const preset of FALLBACK_CITY_PRESETS) {
    byId.set(preset.city_id, preset);
  }
  for (const item of remote) {
    if (item && item.city_id) {
      byId.set(item.city_id, item);
    }
  }
  return Array.from(byId.values()).sort((a, b) => {
    if (a.is_preset !== b.is_preset) return a.is_preset ? -1 : 1;
    return a.display_name.localeCompare(b.display_name);
  });
}

interface MultiCityModalProps {
  open: boolean;
  onClose: () => void;
  activeCity: CityConfigItem;
  onSelectCity: (city: CityConfigItem) => void;
}

export function MultiCityModal({
  open,
  onClose,
  activeCity,
  onSelectCity,
}: MultiCityModalProps) {
  const [cities, setCities] = useState<CityConfigItem[]>(FALLBACK_CITY_PRESETS);
  const [sourceMode, setSourceMode] = useState<"live" | "fallback">("fallback");
  const [loadingList, setLoadingList] = useState(false);

  // Upload custom store CSV/JSON form state
  const [cityIdInput, setCityIdInput] = useState("");
  const [displayNameInput, setDisplayNameInput] = useState("");
  const [circuityInput, setCircuityInput] = useState("1.32");
  const [timezoneInput, setTimezoneInput] = useState("Asia/Kolkata");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadCities = useCallback(async () => {
    setLoadingList(true);
    try {
      const remote = await pulseApi.listCities();
      setCities(mergeCities(remote));
      setSourceMode("live");
    } catch {
      setCities(FALLBACK_CITY_PRESETS);
      setSourceMode("fallback");
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void loadCities();
  }, [open, loadCities]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setUploadError(null);
    setUploadSuccess(null);

    const slug = cityIdInput
      .trim()
      .toLowerCase()
      .replaceAll(/[^a-z0-9-]+/g, "-")
      .replaceAll(/^-|-$/g, "");
    const displayName = displayNameInput.trim();
    const circuity = Number(circuityInput);

    if (!slug) {
      setUploadError("Provide a valid city slug (e.g. pune-koram).");
      return;
    }
    if (!displayName) {
      setUploadError("Provide a display name for the city.");
      return;
    }
    if (!selectedFile) {
      setUploadError("Choose a .csv or .json store coordinate file.");
      return;
    }
    if (!Number.isFinite(circuity) || circuity < 1.0 || circuity > 3.0) {
      setUploadError("Circuity factor must be between 1.00 and 3.00.");
      return;
    }

    setUploading(true);
    try {
      const created = await pulseApi.uploadCityStores({
        file: selectedFile,
        city_id: slug,
        display_name: displayName,
        circuity_factor: circuity,
        timezone: timezoneInput.trim() || "Asia/Kolkata",
      });
      setCities((prev) => mergeCities([...prev, created]));
      setSourceMode("live");
      onSelectCity(created);
      setUploadSuccess(
        `Uploaded ${created.display_name} (${created.stores.length} stores). Active badge updated.`,
      );
      setCityIdInput("");
      setDisplayNameInput("");
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    } catch (err) {
      setUploadError(
        err instanceof Error
          ? err.message
          : "City store upload failed. Check file format and backend connectivity.",
      );
    } finally {
      setUploading(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="multi-city-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2, ease: RF_EASE }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-forest/58 p-4 backdrop-blur-[4px]"
          onClick={onClose}
          role="dialog"
          aria-modal="true"
          aria-labelledby="multi-city-modal-title"
        >
          <motion.div
            key="multi-city-dialog"
            initial={{ opacity: 0, scale: 0.94, y: 14 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 10 }}
            transition={{ type: "spring", stiffness: 360, damping: 32, mass: 0.85 }}
            className="max-h-[88vh] w-full max-w-2xl overflow-y-auto rounded-[16px] border border-rule-dark bg-panel-dark text-surface shadow-[0_24px_60px_rgba(25,44,38,0.28)]"
            onClick={(e) => e.stopPropagation()}
          >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-rule-dark bg-forest px-5 py-4 text-sidebar-ink">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-pulse text-ink">
              <Globe2 className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2
                id="multi-city-modal-title"
                className="font-display text-[17px] font-semibold leading-tight"
              >
                Multi-city hub &amp; onboarding
              </h2>
              <p className="text-[12px] text-sidebar-ink/75">
                Switch active city projection metadata or upload custom store
                CSV/JSON without restarting the engine.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close multi-city modal"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] bg-white/10 text-sidebar-ink transition-colors hover:bg-white/20"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-5 p-5">
          {/* Presets + Tenant Custom Cities */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-[14px] font-semibold text-surface">
                Available city presets &amp; custom hubs
              </h3>
              <div className="flex items-center gap-2">
                <span
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium",
                    sourceMode === "live"
                      ? "bg-ok-wash text-ok-text"
                      : "bg-pulse-wash text-amber-text",
                  )}
                >
                  {sourceMode === "fallback" && (
                    <WifiOff className="h-3 w-3" />
                  )}
                  {sourceMode === "live" ? "Live tenant API" : "Offline presets"}
                </span>
                <button
                  type="button"
                  onClick={() => void loadCities()}
                  className="inline-flex h-7 items-center gap-1 rounded-[7px] border border-rule-dark bg-track-dark px-2 text-[11px] font-medium text-surface hover:border-forest"
                >
                  <RefreshCw
                    className={cn("h-3 w-3", loadingList && "animate-spin")}
                  />
                  Refresh
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {cities.map((city, idx) => {
                const isActive = city.city_id === activeCity.city_id;
                return (
                  <motion.button
                    key={city.city_id}
                    type="button"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{
                      duration: 0.22,
                      delay: Math.min(idx, 6) * 0.04,
                      ease: RF_EASE,
                    }}
                    whileHover={{ y: -2 }}
                    whileTap={{ scale: 0.985 }}
                    onClick={() => {
                      onSelectCity(city);
                      onClose();
                    }}
                    className={cn(
                      "rounded-[12px] border p-3 text-left transition-all duration-200",
                      isActive
                        ? "border-pulse bg-mint/60 shadow-[0_6px_16px_rgba(229,173,72,0.16)] ring-1 ring-pulse/60"
                        : "border-rule-dark bg-track-dark hover:border-forest hover:bg-panel-dark hover:shadow-[0_6px_14px_rgba(25,44,38,0.06)]",
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="flex items-center gap-1.5 text-[14px] font-semibold text-surface">
                          <MapPin className="h-3.5 w-3.5 shrink-0 text-teal-text" />
                          <span className="truncate">{city.display_name}</span>
                        </p>
                        <p className="mt-0.5 font-mono text-[11px] text-soft-dark">
                          {city.city_id}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span className="rounded-full border border-rule-dark bg-panel-dark px-2 py-0.5 text-[10px] font-medium text-soft-dark">
                          {city.is_preset ? "Preset" : "Custom"}
                        </span>
                        {isActive && (
                          <CheckCircle2 className="h-4.5 w-4.5 text-ok-text" />
                        )}
                      </div>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-soft-dark">
                      <span>{city.stores.length} stores</span>
                      <span>·</span>
                      <span className="font-mono">
                        {city.circuity_factor.toFixed(2)}x detour
                      </span>
                      <span>·</span>
                      <span className="font-mono">
                        {city.center_lat.toFixed(2)}, {city.center_lon.toFixed(2)}
                      </span>
                    </div>
                  </motion.button>
                );
              })}
            </div>
          </section>

          {/* Upload Custom Store CSV/JSON */}
          <section className="space-y-3 rounded-[12px] border border-rule-dark bg-track-dark p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="inline-flex items-center gap-1.5 font-display text-[14px] font-semibold text-surface">
                <Upload className="h-4 w-4 text-teal-text" />
                Upload Custom Store CSV / JSON
              </h3>
              <span className="font-mono text-[10px] text-soft-dark">
                code, name, lat, lon
              </span>
            </div>

            <form onSubmit={(e) => void handleUploadSubmit(e)} className="space-y-3">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="city-slug-input"
                    className="block text-[11px] font-medium text-soft-dark"
                  >
                    City ID slug
                  </label>
                  <input
                    id="city-slug-input"
                    type="text"
                    value={cityIdInput}
                    onChange={(e) => setCityIdInput(e.target.value)}
                    placeholder="e.g. pune-west"
                    className="mt-1 h-9 w-full rounded-[8px] border border-rule-dark bg-panel-dark px-2.5 font-mono text-[12px] text-surface placeholder:font-sans placeholder:text-soft-dark focus:border-forest focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="city-name-input"
                    className="block text-[11px] font-medium text-soft-dark"
                  >
                    Display name
                  </label>
                  <input
                    id="city-name-input"
                    type="text"
                    value={displayNameInput}
                    onChange={(e) => setDisplayNameInput(e.target.value)}
                    placeholder="e.g. Pune West (Baner)"
                    className="mt-1 h-9 w-full rounded-[8px] border border-rule-dark bg-panel-dark px-2.5 text-[12px] text-surface placeholder:text-soft-dark focus:border-forest focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="city-circuity-input"
                    className="block text-[11px] font-medium text-soft-dark"
                  >
                    Circuity factor
                  </label>
                  <input
                    id="city-circuity-input"
                    type="number"
                    step="0.01"
                    min="1.0"
                    max="3.0"
                    value={circuityInput}
                    onChange={(e) => setCircuityInput(e.target.value)}
                    className="mt-1 h-9 w-full rounded-[8px] border border-rule-dark bg-panel-dark px-2.5 font-mono text-[12px] text-surface focus:border-forest focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="city-tz-input"
                    className="block text-[11px] font-medium text-soft-dark"
                  >
                    Timezone
                  </label>
                  <input
                    id="city-tz-input"
                    type="text"
                    value={timezoneInput}
                    onChange={(e) => setTimezoneInput(e.target.value)}
                    className="mt-1 h-9 w-full rounded-[8px] border border-rule-dark bg-panel-dark px-2.5 font-mono text-[12px] text-surface focus:border-forest focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="city-stores-file"
                  className="block text-[11px] font-medium text-soft-dark"
                >
                  Store coordinates file (.csv or .json, max 2 MB)
                </label>
                <input
                  ref={fileInputRef}
                  id="city-stores-file"
                  type="file"
                  accept=".csv,.json,text/csv,application/json"
                  onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
                  className="mt-1 block w-full rounded-[8px] border border-rule-dark bg-panel-dark px-2.5 py-1.5 text-[12px] text-surface file:mr-2.5 file:rounded-[6px] file:border-0 file:bg-forest file:px-2.5 file:py-1 file:text-[11px] file:font-semibold file:text-sidebar-ink hover:file:opacity-90"
                />
              </div>

              {uploadError && (
                <p className="rounded-[8px] border border-alarm/40 bg-alarm-wash px-3 py-2 text-[12px] text-alarm-text">
                  {uploadError}
                </p>
              )}

              {uploadSuccess && (
                <p className="rounded-[8px] border border-ok/40 bg-ok-wash px-3 py-2 text-[12px] text-ok-text">
                  {uploadSuccess}
                </p>
              )}

              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] text-soft-dark">
                  Updates Rapid Flow projection metadata live (no backend restart).
                </p>
                <motion.button
                  type="submit"
                  whileTap={{ scale: 0.97 }}
                  disabled={uploading}
                  className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[9px] bg-forest px-3.5 text-[12px] font-semibold text-sidebar-ink transition-opacity hover:opacity-95 disabled:opacity-55"
                >
                  {uploading ? (
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5 text-pulse" />
                  )}
                  {uploading ? "Uploading..." : "Upload & Switch"}
                </motion.button>
              </div>
            </form>
          </section>
        </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
