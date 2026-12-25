"use client";

import Link from "next/link";
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from "framer-motion";
import {
  Activity,
  ArrowRight,
  Bike,
  CircleCheck,
  LayoutDashboard,
  MapPin,
  Package,
  Route,
  ScanBarcode,
  ShoppingBag,
  Store,
  TriangleAlert,
} from "lucide-react";
import { useEffect, useState } from "react";
import { LandingHeader } from "@/components/layout/LandingHeader";
import { APP_FULL_NAME, APP_NAME } from "@/constants";
import { HeroCityDiorama3D } from "./HeroCityDiorama3D";
import { LandingCapabilities } from "./LandingCapabilities";
import styles from "./Landing.module.css";

function RiderGlyph() {
  return (
    <svg
      viewBox="0 0 80 64"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path opacity=".45" d="M12 25h13M3 34h17M9 43h7" />
      <circle cx="30" cy="52" r="7" />
      <circle cx="66" cy="52" r="7" />
      <path
        d="M20 47q3-12 14-12h9l4 12h8l4-16-3-5h7l3 13q6 1 9 7-15-5-18 6L20 49Z"
        fill="var(--paper)"
      />
      <path
        d="M32 34q4-14 13-17l7 8 9 1-1 4-12-1-5-4-3 7 9 4 2 11h-6l-2-8-11-3Z"
        fill="var(--mint)"
      />
      <circle cx="52" cy="13" r="5" />
      <path d="M46 15a7 7 0 1 1 13-5h-8v5Z" fill="var(--pulse)" stroke="var(--pulse)" />
    </svg>
  );
}

interface RecoveryStep {
  code: string;
  title: string;
  detail: string;
  summary: string;
  latency: string;
  engine: string;
  outcome: string;
  icon: React.ReactNode;
}

const RECOVERY_STEPS: RecoveryStep[] = [
  {
    code: "01",
    title: "Item stockout",
    detail: "detected",
    summary:
      "Bin-level telemetry flags an A-SKU depletion at DS-1 Koramangala before the picker walks down the aisle.",
    latency: "< 18 ms signal",
    engine: "Inventory Sentinel",
    outcome: "Zero wasted pick time",
    icon: (
      <>
        <Package />
        <TriangleAlert />
      </>
    ),
  },
  {
    code: "02",
    title: "Alternate",
    detail: "dark store selected",
    summary:
      "Scores neighbouring hubs DS-2 through DS-5 on live inventory, cold-chain thermal headroom and road distance.",
    latency: "O(1) failover",
    engine: "Failover Store Router",
    outcome: "DS-2 HSR selected instantly",
    icon: (
      <>
        <Store />
        <MapPin />
      </>
    ),
  },
  {
    code: "03",
    title: "Orders",
    detail: "re-routed",
    summary:
      "Active baskets shift smoothly into DS-2’s next FEFO pick wave while preserving customer promise intervals.",
    latency: "3.3 ms tick",
    engine: "Wave Graph Rerouter",
    outcome: "Conformal ETA updated live",
    icon: <Route />,
  },
  {
    code: "04",
    title: "Rider",
    detail: "reassigned",
    summary:
      "Nearest available EV rider locks onto the new hub coordinates with turn-by-turn weather-adjusted routing.",
    latency: "Live telemetry",
    engine: "EV Fleet Dispatch",
    outcome: "Minimal deadhead miles",
    icon: <RiderGlyph />,
  },
  {
    code: "05",
    title: "Delivery",
    detail: "restored",
    summary:
      "Customer receives a verified, cold-chain-safe drop-off with no order cancellation and full SLA transparency.",
    latency: "SLA protected",
    engine: "Conformal ETA Tracker",
    outcome: "Network back in balance",
    icon: (
      <>
        <Package />
        <CircleCheck />
      </>
    ),
  },
];

const HERO_METRICS = [
  { value: "5", label: "dark store hubs" },
  { value: "< 10 min", label: "target SLA" },
  { value: "3.3 ms", label: "dispatch tick" },
  { value: "O(1)", label: "failover swaps" },
];

const SURFACES = [
  {
    href: "/ops",
    route: "/ops",
    title: "Control Tower",
    description:
      "Command Bengaluru operations with live maps, alerts, fleet health and scenario simulations.",
    tag: "Operations desk",
    accent: "amber" as const,
    Icon: LayoutDashboard,
  },
  {
    href: "/order",
    route: "/order",
    title: "Customer Checkout",
    description:
      "Interactive cart with live conformal ETA bands, flex nudges and instant O(1) SKU substitution.",
    tag: "Live shopper flow",
    accent: "mint" as const,
    Icon: ShoppingBag,
  },
  {
    href: "/rider",
    route: "/rider",
    title: "Rider PWA",
    description:
      "Active trip monitor, SLA countdown ring, delivery telemetry and one-tap breakdown rescue.",
    tag: "Field courier app",
    accent: "teal" as const,
    Icon: Bike,
  },
  {
    href: "/picker",
    route: "/picker",
    title: "Picker Handheld",
    description:
      "JIT and FEFO bay queues, frozen -18°C thermal-cap guards and near-expiry bundle nudges.",
    tag: "Dark-store terminal",
    accent: "ivory" as const,
    Icon: ScanBarcode,
  },
];

const EASE_OUT: [number, number, number, number] = [0.22, 1, 0.36, 1];

export function LandingExperienceClient() {
  const reduced = Boolean(useReducedMotion());
  const [activeStep, setActiveStep] = useState(0);
  const [isPaused, setIsPaused] = useState(false);

  useEffect(() => {
    if (reduced || isPaused) return;
    const id = window.setInterval(() => {
      setActiveStep((prev) => (prev + 1) % RECOVERY_STEPS.length);
    }, 2800);
    return () => window.clearInterval(id);
  }, [reduced, isPaused]);

  const currentStep = RECOVERY_STEPS[activeStep];
  const progressPct = (activeStep / (RECOVERY_STEPS.length - 1)) * 100;

  return (
    <MotionConfig reducedMotion="user">
      <div className={styles.landing}>
        <LandingHeader />

        <main>
          {/* HERO */}
          <section className={styles.hero}>
            <div className={styles.wrap}>
              <div className={styles.heroGrid}>
                <div className={styles.copy}>
                  <motion.div
                    className={styles.heroEyebrow}
                    initial={reduced ? false : { opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.45, ease: EASE_OUT }}
                  >
                    <Activity size={13} aria-hidden="true" />
                    <span>SE Bengaluru Quick-Commerce Network</span>
                  </motion.div>

                  <motion.h1
                    className={styles.heroTitle}
                    initial={reduced ? false : { opacity: 0, y: 18 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.58, delay: 0.06, ease: EASE_OUT }}
                  >
                    Smarter decisions.
                    <br />
                    Smoother{" "}
                    <span className={styles.heroUnderlineWrap}>
                      deliveries.
                      <svg
                        viewBox="0 0 260 26"
                        className={styles.heroUnderlineSvg}
                        aria-hidden="true"
                      >
                        <motion.path
                          d="M6 19 Q122 -2 254 11"
                          stroke="var(--pulse)"
                          strokeWidth="8.5"
                          strokeLinecap="round"
                          fill="none"
                          initial={reduced ? { pathLength: 1 } : { pathLength: 0 }}
                          animate={{ pathLength: 1 }}
                          transition={{
                            duration: reduced ? 0 : 0.85,
                            delay: reduced ? 0 : 0.42,
                            ease: EASE_OUT,
                          }}
                        />
                      </svg>
                    </span>
                  </motion.h1>

                  <motion.p
                    className={styles.heroSub}
                    initial={reduced ? false : { opacity: 0, y: 16 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.52, delay: 0.16, ease: EASE_OUT }}
                  >
                    {APP_NAME} brings stores, riders and deliveries together in one
                    intelligent operational network.
                  </motion.p>

                  <motion.div
                    className={styles.heroCtas}
                    initial={reduced ? false : { opacity: 0, y: 16 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, delay: 0.24, ease: EASE_OUT }}
                  >
                    <Link href="/ops" className={styles.ctaPrimary}>
                      Launch Control Tower
                      <ArrowRight size={18} className={styles.ctaArrow} aria-hidden="true" />
                    </Link>
                    <Link href="/order" className={styles.ctaSecondary}>
                      Try Live Checkout
                    </Link>
                  </motion.div>

                  <motion.dl
                    className={styles.heroMetrics}
                    aria-label="System performance profile"
                    initial={reduced ? false : { opacity: 0, y: 14 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, delay: 0.34, ease: EASE_OUT }}
                  >
                    {HERO_METRICS.map((item) => (
                      <div key={item.label} className={styles.heroMetricItem}>
                        <dt className={styles.heroMetricLabel}>{item.label}</dt>
                        <dd className={styles.heroMetricValue}>{item.value}</dd>
                      </div>
                    ))}
                  </motion.dl>
                </div>

                <motion.div
                  className={styles.heroVisual}
                  initial={reduced ? false : { opacity: 0, scale: 0.97, y: 14 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  transition={{ duration: 0.72, delay: 0.12, ease: EASE_OUT }}
                >
                  <HeroCityDiorama3D />
                </motion.div>
              </div>
            </div>
          </section>

          {/* APPROACH / INTERACTIVE RECOVERY PIPELINE */}
          <section
            id="approach"
            className={styles.approach}
            onMouseEnter={() => setIsPaused(true)}
            onMouseLeave={() => setIsPaused(false)}
          >
            <div className={styles.wrap}>
              <h2 className={styles.approachHeading}>
                One order. A coordinated network.
              </h2>
              <p className={styles.approachSub}>
                How {APP_NAME} keeps urban deliveries running smoothly — select any
                stage to inspect the recovery handoff.
              </p>

              <div className={styles.pipelineWrap}>
                {/* Connector tracks (desktop horizontal) */}
                <div className={styles.pipelineTrack} aria-hidden="true">
                  <div className={styles.pipelineTrackDash} />
                  <motion.div
                    className={styles.pipelineTrackActive}
                    animate={{ scaleX: progressPct / 100 }}
                    transition={{ duration: reduced ? 0 : 0.48, ease: EASE_OUT }}
                  />
                </div>

                <ol className={styles.steps}>
                  {RECOVERY_STEPS.map((step, index) => {
                    const isActive = index === activeStep;
                    const isCompleted = index < activeStep;
                    return (
                      <li key={step.code} className={styles.stepItem}>
                        <button
                          type="button"
                          onClick={() => {
                            setActiveStep(index);
                            setIsPaused(true);
                          }}
                          onFocus={() => setActiveStep(index)}
                          aria-pressed={isActive}
                          className={`${styles.stepBtn} ${
                            isActive ? styles.stepBtnActive : ""
                          } ${isCompleted ? styles.stepBtnDone : ""}`}
                        >
                          <span className={styles.stepIndex} aria-hidden="true">
                            {step.code}
                          </span>
                          <span className={styles.stepIconBox} aria-hidden="true">
                            {step.icon}
                          </span>
                          <strong className={styles.stepTitle}>
                            {step.title}
                            <br />
                            {step.detail}
                          </strong>
                          <span className={styles.stepNodeDot} aria-hidden="true" />
                        </button>
                      </li>
                    );
                  })}
                </ol>
              </div>

              {/* Animated Stage Detail Card */}
              <div className={styles.stepDetailShell} aria-live="polite">
                <AnimatePresence mode="wait">
                  <motion.div
                    key={currentStep.code}
                    className={styles.stepDetailCard}
                    initial={reduced ? { opacity: 1 } : { opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reduced ? { opacity: 1 } : { opacity: 0, y: -8 }}
                    transition={{ duration: reduced ? 0 : 0.28, ease: EASE_OUT }}
                  >
                    <div className={styles.stepDetailMain}>
                      <span className={styles.stepDetailTag}>
                        Step {currentStep.code} · {currentStep.title} {currentStep.detail}
                      </span>
                      <p className={styles.stepDetailText}>{currentStep.summary}</p>
                    </div>

                    <div className={styles.stepDetailMeta}>
                      <div className={styles.stepMetaPill}>
                        <small>Target latency</small>
                        <b>{currentStep.latency}</b>
                      </div>
                      <div className={styles.stepMetaPill}>
                        <small>Engine module</small>
                        <b>{currentStep.engine}</b>
                      </div>
                      <div className={`${styles.stepMetaPill} ${styles.stepMetaPillOk}`}>
                        <small>Network outcome</small>
                        <b>{currentStep.outcome}</b>
                      </div>
                    </div>
                  </motion.div>
                </AnimatePresence>

                <div className={styles.stepDotsRow} role="tablist" aria-label="Select pipeline step">
                  {RECOVERY_STEPS.map((step, i) => (
                    <button
                      key={step.code}
                      type="button"
                      role="tab"
                      aria-selected={i === activeStep}
                      aria-label={`Inspect step ${step.code}: ${step.title} ${step.detail}`}
                      className={`${styles.stepDotBtn} ${
                        i === activeStep ? styles.stepDotBtnActive : ""
                      }`}
                      onClick={() => {
                        setActiveStep(i);
                        setIsPaused(true);
                      }}
                    />
                  ))}
                </div>
              </div>
            </div>
          </section>

          {/* CAPABILITIES BENTO */}
          <LandingCapabilities />

          {/* EXPLORE EVERY SURFACE — DEEP FOREST SHOWCASE BAND & FOOTER */}
          <section id="surfaces" className={styles.surfaces}>
            <div className={styles.surfacesGlow} aria-hidden="true" />
            <div className={styles.wrap}>
              <div className={styles.surfacesHead}>
                <div>
                  <p className={styles.surfacesEyebrow}>Interactive workspaces</p>
                  <h2 className={styles.surfacesHeading}>
                    {`Explore every surface of ${APP_NAME}.`}
                  </h2>
                </div>
                <p className={styles.surfacesSub}>
                  Jump directly into the live command center or test how shoppers,
                  riders and pickers stay synchronized in real time.
                </p>
              </div>

              <div className={styles.surfacesGrid}>
                {SURFACES.map(({ href, route, title, description, tag, accent, Icon }) => (
                  <Link
                    key={route}
                    href={href}
                    className={`${styles.surfaceCard} ${styles[`surfaceAccent_${accent}`]}`}
                  >
                    <div className={styles.surfaceTop}>
                      <span className={styles.surfaceIcon} aria-hidden="true">
                        <Icon size={20} strokeWidth={1.85} />
                      </span>
                      <span className={styles.surfaceRoute}>{route}</span>
                    </div>

                    <h3 className={styles.surfaceTitle}>{title}</h3>
                    <p className={styles.surfaceDesc}>{description}</p>

                    <div className={styles.surfaceFoot}>
                      <span>{tag}</span>
                      <span className={styles.surfaceOpen}>
                        Open
                        <ArrowRight size={15} className={styles.surfaceArrow} aria-hidden="true" />
                      </span>
                    </div>
                  </Link>
                ))}
              </div>

              <footer className={styles.footer}>
                <div className={styles.footerBrand}>
                  <strong>
                    <span className={styles.brandDot} aria-hidden="true" />
                    {APP_NAME}
                  </strong>
                  <span>{APP_FULL_NAME}</span>
                </div>
                <div className={styles.footerLinks}>
                  <a href="#approach">Approach</a>
                  <a href="#capabilities">Capabilities</a>
                  <Link href="/ops">Control Tower</Link>
                  <span className={styles.footerRegion}>SE Bengaluru · 5 hubs</span>
                </div>
              </footer>
            </div>
          </section>
        </main>
      </div>
    </MotionConfig>
  );
}
