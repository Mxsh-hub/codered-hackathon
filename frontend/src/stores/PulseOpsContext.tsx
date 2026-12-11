"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  useOpsSettings,
  type OpsSettingsState,
} from "@/hooks/useOpsSettings";
import {
  FULL_PULSE_FLAGS,
  generateOrderStream,
  SinglePolicySimulator,
} from "@/services/simulation/engine";
import {
  buildOperationalIncidents,
  type EnrichedIncident,
} from "@/services/simulation/operationalAdapter";
import { SCENARIOS } from "@/services/simulation/scenarios";
import type {
  ActiveOrderState,
  DecomposedETA,
  PolicySnapshot,
  Vec2Km,
} from "@/services/simulation/types";
import type { OpsNavSection } from "@/types";

export interface SelectedMapEntity {
  type: "store" | "rider" | "order";
  id: number;
}

interface PulseOpsContextValue {
  snapshot: PolicySnapshot;
  snapshotRef: React.MutableRefObject<PolicySnapshot>;
  activeSection: OpsNavSection;
  setActiveSection: (section: OpsNavSection) => void;
  isLiveTicking: boolean;
  setIsLiveTicking: (running: boolean) => void;
  resetOperationalSnapshot: () => void;
  selectedMapEntity: SelectedMapEntity | null;
  setSelectedMapEntity: (entity: SelectedMapEntity | null) => void;
  selectedOrderId: number | null;
  setSelectedOrderId: (id: number | null) => void;
  selectedRiderId: number | null;
  setSelectedRiderId: (id: number | null) => void;
  selectedStoreId: number;
  setSelectedStoreId: (id: number) => void;
  selectedLocality: string;
  setSelectedLocality: (locality: string) => void;
  acknowledgedIncidentIds: string[];
  toggleAcknowledgeIncident: (id: string) => void;
  incidents: EnrichedIncident[];
  activeIncidentCount: number;
  viewEntityOnMap: (entity: SelectedMapEntity) => void;
  estimateCustomerQuote: (params: {
    pos: Vec2Km;
    itemCount: number;
    hasHighVelSku: boolean;
    acceptSubstitution: boolean;
    acceptFlexSlot: boolean;
    isGatedSociety: boolean;
  }) => DecomposedETA;
  placeDemoCustomerOrder: (params: {
    pos: Vec2Km;
    label: string;
    itemCount: number;
    basketValueInr: number;
    skuNames: string[];
    hasHighVelSku: boolean;
    acceptSubstitution: boolean;
    acceptFlexSlot: boolean;
    isGatedSociety: boolean;
  }) => ActiveOrderState;
  lastCustomerOrderId: number | null;
  settings: OpsSettingsState;
  updateSetting: <K extends keyof OpsSettingsState>(
    key: K,
    value: OpsSettingsState[K],
  ) => void;
  resetSettings: () => void;
}

const PulseOpsContext = createContext<PulseOpsContextValue | null>(null);

const INITIAL_DEMO_MINUTE = 708; // 18:48 in SC-01 (evening peak + monsoon + DS-1 stockout recovery active)

function createSeededOperationalSim(): SinglePolicySimulator {
  const scenario = SCENARIOS["SC-01"];
  const { orders } = generateOrderStream(scenario);
  const sim = new SinglePolicySimulator(
    "pulse",
    scenario,
    orders,
    FULL_PULSE_FLAGS,
  );
  const ticks = Math.floor(INITIAL_DEMO_MINUTE / (scenario.tickSec / 60));
  for (let i = 0; i < ticks; i++) {
    sim.stepTick();
  }
  return sim;
}

export function PulseOpsProvider({
  children,
  initialSection = "overview",
}: {
  children: React.ReactNode;
  initialSection?: OpsNavSection;
}) {
  const simRef = useRef<SinglePolicySimulator | null>(null);
  if (simRef.current === null) {
    simRef.current = createSeededOperationalSim();
  }

  const [snapshot, setSnapshot] = useState<PolicySnapshot>(() =>
    simRef.current!.getSnapshot(),
  );
  const snapshotRef = useRef<PolicySnapshot>(snapshot);
  snapshotRef.current = snapshot;

  const { settings, hydrated, updateSetting, resetSettings } = useOpsSettings();

  const [activeSection, setActiveSection] =
    useState<OpsNavSection>(initialSection);
  const [isLiveTicking, setIsLiveTicking] = useState(true);
  const [selectedMapEntity, setSelectedMapEntity] =
    useState<SelectedMapEntity | null>(null);
  const [selectedOrderId, setSelectedOrderId] = useState<number | null>(null);
  const [selectedRiderId, setSelectedRiderId] = useState<number | null>(null);
  const [selectedStoreId, setSelectedStoreId] = useState<number>(0);
  const [selectedLocality, setSelectedLocality] =
    useState<string>("All locations");
  const [acknowledgedIncidentIds, setAcknowledgedIncidentIds] = useState<
    string[]
  >([]);
  const [lastCustomerOrderId, setLastCustomerOrderId] = useState<number | null>(
    null,
  );

  // Sync default locality once settings hydrate
  useEffect(() => {
    if (hydrated && settings.defaultLocality) {
      setSelectedLocality(settings.defaultLocality);
    }
  }, [hydrated, settings.defaultLocality]);

  // Gentle simulated operational tick while inspecting live operational tabs
  useEffect(() => {
    if (!isLiveTicking || settings.reducedMotion) return;
    if (activeSection === "simulation-lab") return;

    const timer = window.setInterval(() => {
      const sim = simRef.current;
      if (!sim) return;
      if (sim.simMin >= 775) {
        // Loop cleanly back to evening surge window so live twin never stalls at 23:00
        const refreshed = createSeededOperationalSim();
        simRef.current = refreshed;
        const next = refreshed.getSnapshot();
        snapshotRef.current = next;
        setSnapshot(next);
      } else {
        sim.stepTick();
        const next = sim.getSnapshot();
        snapshotRef.current = next;
        setSnapshot(next);
      }
    }, 1800);

    return () => window.clearInterval(timer);
  }, [isLiveTicking, settings.reducedMotion, activeSection]);

  const resetOperationalSnapshot = useCallback(() => {
    simRef.current = createSeededOperationalSim();
    const next = simRef.current.getSnapshot();
    snapshotRef.current = next;
    setSnapshot(next);
    setLastCustomerOrderId(null);
  }, []);

  const toggleAcknowledgeIncident = useCallback((id: string) => {
    setAcknowledgedIncidentIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }, []);

  const viewEntityOnMap = useCallback((entity: SelectedMapEntity) => {
    setSelectedMapEntity(entity);
    setActiveSection("live-operations");
  }, []);

  const estimateCustomerQuote = useCallback(
    (params: {
      pos: Vec2Km;
      itemCount: number;
      hasHighVelSku: boolean;
      acceptSubstitution: boolean;
      acceptFlexSlot: boolean;
      isGatedSociety: boolean;
    }) => {
      return simRef.current!.estimateCustomerETA(
        params.pos,
        params.itemCount,
        params.hasHighVelSku,
        params.acceptSubstitution,
        params.acceptFlexSlot,
        undefined,
        params.isGatedSociety,
      );
    },
    [],
  );

  const placeDemoCustomerOrder = useCallback(
    (params: {
      pos: Vec2Km;
      label: string;
      itemCount: number;
      basketValueInr: number;
      skuNames: string[];
      hasHighVelSku: boolean;
      acceptSubstitution: boolean;
      acceptFlexSlot: boolean;
      isGatedSociety: boolean;
    }) => {
      const created = simRef.current!.injectCustomerOrder(params);
      // Advance 1 tick so dispatch can immediately pick up or evaluate
      simRef.current!.stepTick();
      const next = simRef.current!.getSnapshot();
      snapshotRef.current = next;
      setSnapshot(next);
      setLastCustomerOrderId(created.id);
      return (
        next.activeOrders.find((o) => o.id === created.id) ?? created
      );
    },
    [],
  );

  const incidents = useMemo(
    () => buildOperationalIncidents(snapshot, acknowledgedIncidentIds),
    [snapshot, acknowledgedIncidentIds],
  );

  const activeIncidentCount = useMemo(
    () => incidents.filter((inc) => inc.status === "Active").length,
    [incidents],
  );

  const value: PulseOpsContextValue = {
    snapshot,
    snapshotRef,
    activeSection,
    setActiveSection,
    isLiveTicking,
    setIsLiveTicking,
    resetOperationalSnapshot,
    selectedMapEntity,
    setSelectedMapEntity,
    selectedOrderId,
    setSelectedOrderId,
    selectedRiderId,
    setSelectedRiderId,
    selectedStoreId,
    setSelectedStoreId,
    selectedLocality,
    setSelectedLocality,
    acknowledgedIncidentIds,
    toggleAcknowledgeIncident,
    incidents,
    activeIncidentCount,
    viewEntityOnMap,
    estimateCustomerQuote,
    placeDemoCustomerOrder,
    lastCustomerOrderId,
    settings,
    updateSetting,
    resetSettings,
  };

  return (
    <PulseOpsContext.Provider value={value}>
      {children}
    </PulseOpsContext.Provider>
  );
}

export function usePulseOps(): PulseOpsContextValue {
  const ctx = useContext(PulseOpsContext);
  if (!ctx) {
    throw new Error("usePulseOps must be used inside PulseOpsProvider");
  }
  return ctx;
}
