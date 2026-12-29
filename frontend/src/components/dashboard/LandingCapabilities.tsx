"use client";

import { useRef } from "react";
import { motion, useInView } from "framer-motion";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { ChartNoAxesCombined, CloudRain, Route, Warehouse } from "lucide-react";
import { SpotlightCard } from "@/components/ui/kinetic-primitives";
import { PulseBeacon } from "@/components/ui/motion-primitives";
import styles from "./Landing.module.css";

interface CapabilityCardData {
  id: "fulfilment" | "dispatch" | "recovery" | "visibility";
  index: string;
  span: "wide" | "compact";
  title: string;
  description: string;
  badge: string;
  tags: [string, string];
  spotlightColor: string;
  borderGlow: string;
  Icon: typeof Warehouse;
}

const CAPABILITIES: CapabilityCardData[] = [
  {
    id: "fulfilment",
    index: "01",
    span: "wide",
    title: "Intelligent fulfilment",
    description:
      "Balance dark-store stock, picking queues and cold-chain shelves before orders hit bottlenecks.",
    badge: "DS-1 .. DS-5",
    tags: ["FEFO bins", "Pick capacity"],
    spotlightColor: "rgba(67, 151, 132, 0.24)",
    borderGlow: "rgba(67, 151, 132, 0.72)",
    Icon: Warehouse,
  },
  {
    id: "dispatch",
    index: "02",
    span: "compact",
    title: "Smarter dispatch",
    description:
      "Synchronize rider availability, batched waves and live EV routing in every 3.3 ms dispatch tick.",
    badge: "3.3 ms tick",
    tags: ["Wave routing", "EV fleet"],
    spotlightColor: "rgba(229, 173, 72, 0.34)",
    borderGlow: "rgba(204, 148, 48, 0.76)",
    Icon: Route,
  },
  {
    id: "recovery",
    index: "03",
    span: "compact",
    title: "Adaptive recovery",
    description:
      "Detect stock-outs and monsoon slowdowns early, then trigger O(1) cross-store failover automatically.",
    badge: "O(1) failover",
    tags: ["Stock-out swap", "Weather cap"],
    spotlightColor: "rgba(71, 125, 133, 0.28)",
    borderGlow: "rgba(71, 125, 133, 0.72)",
    Icon: CloudRain,
  },
  {
    id: "visibility",
    index: "04",
    span: "wide",
    title: "Operational visibility",
    description:
      "Track conformal ETA intervals, SLA tails and hub workload balance across one calm command surface.",
    badge: "P90 · 10.4m",
    tags: ["Conformal ETA", "Live SLA"],
    spotlightColor: "rgba(204, 148, 48, 0.22)",
    borderGlow: "rgba(229, 173, 72, 0.68)",
    Icon: ChartNoAxesCombined,
  },
];

const EASE_OUT: [number, number, number, number] = [0.22, 1, 0.36, 1];

function FulfilmentVisual({ reduced }: { reduced: boolean }) {
  const bins = [
    { label: "Ambient", temp: "22°C", fill: 0.84, alt: 0.72, pct: "84%", color: "#439784" },
    { label: "Chilled", temp: "4°C", fill: 0.68, alt: 0.81, pct: "68%", color: "#477d85" },
    { label: "Frozen", temp: "-18°C", fill: 0.91, alt: 0.84, pct: "91%", color: "#192c26" },
    { label: "FEFO Fast", temp: "< 8m", fill: 0.77, alt: 0.9, pct: "77%", color: "#cc9430" },
  ];

  const bayCells = [
    { cls: "", delay: 0 },
    { cls: styles.capBayCellCold, delay: 0.35 },
    { cls: "", delay: 0.7 },
    { cls: styles.capBayCellHot, delay: 1.05 },
    { cls: styles.capBayCellCold, delay: 0.5 },
    { cls: "", delay: 0.85 },
    { cls: styles.capBayCellHot, delay: 0.2 },
    { cls: "", delay: 1.2 },
    { cls: styles.capBayCellHot, delay: 0.9 },
    { cls: styles.capBayCellCold, delay: 0.15 },
    { cls: "", delay: 0.6 },
    { cls: styles.capBayCellCold, delay: 1.35 },
  ];

  return (
    <div className={styles.capVisualInner}>
      <div className={styles.capMiniHead}>
        <span className={styles.capMiniTitle}>Zone stock &amp; thermal cap telemetry</span>
        <span className={styles.capMiniChipOk}>
          <PulseBeacon tone="ok" size="xs" />
          Balanced
        </span>
      </div>
      <div className={styles.capFulfilGrid}>
        <div className={styles.capMeters}>
          {bins.map((bin, i) => (
            <div key={bin.label} className={styles.capMeterRow}>
              <span className={styles.capMeterLabel}>
                {bin.label}
                <small>{bin.temp}</small>
              </span>
              <div className={styles.capMeterTrack}>
                <motion.div
                  className={styles.capMeterFill}
                  style={{ backgroundColor: bin.color }}
                  initial={{ scaleX: reduced ? bin.fill : bin.fill }}
                  animate={
                    reduced
                      ? { scaleX: bin.fill }
                      : { scaleX: [bin.fill, bin.alt, bin.fill] }
                  }
                  transition={
                    reduced
                      ? { duration: 0 }
                      : {
                          duration: 4.2 + i * 0.55,
                          delay: i * 0.25,
                          repeat: Infinity,
                          ease: "easeInOut",
                        }
                  }
                />
              </div>
              <span className={styles.capMeterVal}>{bin.pct}</span>
            </div>
          ))}
        </div>

        <div className={styles.capBayMatrixWrap} aria-hidden="true">
          <div className={styles.capBayLabel}>
            <span>Aisle bays</span>
            <span>12/12</span>
          </div>
          <div className={styles.capBayGrid}>
            {bayCells.map((cell, i) => (
              <span
                key={i}
                className={`${styles.capBayCell} ${cell.cls}`}
                style={{ animationDelay: `${cell.delay}s` }}
              />
            ))}
          </div>
          <span className={styles.capBayScan} />
        </div>
      </div>
    </div>
  );
}

function DispatchVisual({ reduced }: { reduced: boolean }) {
  return (
    <div className={styles.capVisualInner}>
      <div className={styles.capMiniHead}>
        <span className={styles.capMiniTitle}>Active EV rider wave</span>
        <span className={styles.capMiniChipAmber}>
          <PulseBeacon tone="pulse" size="xs" />
          12 paired
        </span>
      </div>
      <svg
        viewBox="0 0 240 96"
        className={styles.capSvg}
        fill="none"
        aria-hidden="true"
      >
        {/* Radar sweep wedge */}
        {!reduced ? (
          <g className={styles.capRadarSweep}>
            <path
              d="M34 50 L62 24 A40 40 0 0 1 74 50 Z"
              fill="#e5ad48"
              fillOpacity="0.14"
            />
          </g>
        ) : null}

        {/* Continuously expanding radar wave rings */}
        <circle
          cx="34"
          cy="50"
          r="15"
          stroke="#e5ad48"
          strokeOpacity="0.6"
          strokeWidth="1.3"
          className={reduced ? "" : styles.capRadarRing}
        />
        <circle
          cx="34"
          cy="50"
          r="15"
          stroke="#439784"
          strokeOpacity="0.45"
          strokeWidth="1.1"
          className={reduced ? "" : `${styles.capRadarRing} ${styles.capRadarRingDelay}`}
        />

        {/* Guide splines */}
        <path
          d="M34 50 C 86 12, 146 10, 210 20"
          stroke="#192c26"
          strokeOpacity="0.14"
          strokeWidth="2"
          strokeDasharray="3 5"
        />
        <path
          d="M34 50 C 98 48, 146 42, 218 52"
          stroke="#192c26"
          strokeOpacity="0.14"
          strokeWidth="2"
          strokeDasharray="3 5"
        />
        <path
          d="M34 50 C 88 86, 146 84, 202 76"
          stroke="#192c26"
          strokeOpacity="0.14"
          strokeWidth="2"
          strokeDasharray="3 5"
        />

        {/* Active streaming route lines */}
        <path
          d="M34 50 C 86 12, 146 10, 210 20"
          stroke="#cc9430"
          strokeWidth="2.4"
          strokeLinecap="round"
          className={reduced ? "" : styles.capDashStream}
        />
        <path
          d="M34 50 C 98 48, 146 42, 218 52"
          stroke="#439784"
          strokeWidth="2.4"
          strokeLinecap="round"
          className={reduced ? "" : styles.capDashStream}
        />
        <path
          d="M34 50 C 88 86, 146 84, 202 76"
          stroke="#477d85"
          strokeWidth="2.1"
          strokeLinecap="round"
          className={reduced ? "" : styles.capDashStream}
        />

        {/* Orbiting / gliding rider nodes */}
        {!reduced ? (
          <>
            <circle r="4.5" fill="#e5ad48" stroke="#ffffff" strokeWidth="1.8">
              <animateMotion
                dur="3.1s"
                repeatCount="indefinite"
                path="M34 50 C 86 12, 146 10, 210 20"
              />
            </circle>
            <circle r="4.2" fill="#439784" stroke="#ffffff" strokeWidth="1.8">
              <animateMotion
                dur="3.8s"
                begin="0.8s"
                repeatCount="indefinite"
                path="M34 50 C 98 48, 146 42, 218 52"
              />
            </circle>
            <circle r="3.8" fill="#477d85" stroke="#ffffff" strokeWidth="1.6">
              <animateMotion
                dur="4.4s"
                begin="1.5s"
                repeatCount="indefinite"
                path="M34 50 C 88 86, 146 84, 202 76"
              />
            </circle>
          </>
        ) : null}

        {/* Origin hub */}
        <circle cx="34" cy="50" r="8" fill="#192c26" />
        <circle cx="34" cy="50" r="3.2" fill="#f5c869" />

        {/* Destination rider rings */}
        <circle cx="210" cy="20" r="5" fill="#ffffff" stroke="#cc9430" strokeWidth="2.5" />
        <circle cx="218" cy="52" r="5" fill="#ffffff" stroke="#439784" strokeWidth="2.5" />
        <circle cx="202" cy="76" r="4.5" fill="#ffffff" stroke="#477d85" strokeWidth="2.5" />
      </svg>
    </div>
  );
}

function RecoveryVisual({ reduced }: { reduced: boolean }) {
  return (
    <div className={styles.capVisualInner}>
      <div className={styles.capMiniHead}>
        <span className={styles.capMiniTitle}>Failover detour · live reroute</span>
        <span className={styles.capMiniChipTeal}>
          <PulseBeacon tone="rain" size="xs" />
          Protected
        </span>
      </div>
      <svg
        viewBox="0 0 240 96"
        className={styles.capSvg}
        fill="none"
        aria-hidden="true"
      >
        {/* Falling monsoon streaks */}
        <g stroke="#477d85" strokeOpacity="0.28" strokeWidth="1.4" strokeLinecap="round">
          <line x1="68" y1="6" x2="60" y2="24" className={reduced ? "" : styles.capRainTick} />
          <line x1="112" y1="4" x2="104" y2="22" className={reduced ? "" : styles.capRainTickAlt} />
          <line x1="158" y1="8" x2="150" y2="26" className={reduced ? "" : styles.capRainTick} />
          <line x1="194" y1="10" x2="186" y2="28" className={reduced ? "" : styles.capRainTickAlt} />
          <line x1="92" y1="54" x2="84" y2="72" className={reduced ? "" : styles.capRainTickAlt} />
        </g>

        {/* Blocked direct path */}
        <path
          d="M26 48 L 212 28"
          stroke="#bf6852"
          strokeOpacity="0.52"
          strokeWidth="2"
          strokeDasharray="4 5"
        />

        {/* Pulsing stock-out / flood marker */}
        <circle
          cx="112"
          cy="38.5"
          r="9"
          stroke="#bf6852"
          strokeOpacity="0.5"
          strokeWidth="1.4"
          className={reduced ? "" : styles.capRadarRing}
        />
        <circle cx="112" cy="38.5" r="7.5" fill="#f2ded9" stroke="#bf6852" strokeWidth="1.8" />
        <path d="M109 35.5 L 115 41.5 M115 35.5 L 109 41.5" stroke="#bf6852" strokeWidth="1.8" strokeLinecap="round" />

        {/* Dynamic morphing detour arc */}
        <motion.path
          d="M26 48 Q 92 92, 134 68 T 212 28"
          stroke="#439784"
          strokeWidth="3.2"
          strokeLinecap="round"
          animate={
            reduced
              ? undefined
              : {
                  d: [
                    "M26 48 Q 92 92, 134 68 T 212 28",
                    "M26 48 Q 96 80, 138 62 T 212 28",
                    "M26 48 Q 92 92, 134 68 T 212 28",
                  ],
                }
          }
          transition={{ duration: 4.6, repeat: Infinity, ease: "easeInOut" }}
        />

        {/* Luminous traveling dash overlay */}
        <path
          d="M26 48 Q 92 92, 134 68 T 212 28"
          stroke="#f5c869"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeOpacity="0.7"
          className={reduced ? "" : styles.capDashStream}
        />

        {!reduced ? (
          <circle r="4.6" fill="#e5ad48" stroke="#ffffff" strokeWidth="1.8">
            <animateMotion
              dur="3.4s"
              repeatCount="indefinite"
              path="M26 48 Q 92 92, 134 68 T 212 28"
            />
          </circle>
        ) : null}

        {/* Nodes */}
        <circle cx="26" cy="48" r="6.5" fill="#bf6852" stroke="#ffffff" strokeWidth="2" />
        <circle cx="122" cy="72" r="6.5" fill="#439784" stroke="#ffffff" strokeWidth="2" />
        <circle cx="212" cy="28" r="6.5" fill="#192c26" stroke="#ffffff" strokeWidth="2" />

        <text x="14" y="69" fontSize="8.5" fontWeight="700" fill="#8c3d29">DS-1</text>
        <text x="108" y="90" fontSize="8.5" fontWeight="700" fill="#2c5b62">DS-2</text>
        <text x="195" y="16" fontSize="8.5" fontWeight="700" fill="#192c26">Drop</text>
      </svg>
    </div>
  );
}

function VisibilityVisual({ reduced }: { reduced: boolean }) {
  const barTargets: Array<{ base: number; hi: number; lo: number; peak?: boolean }> = [
    { base: 0.44, hi: 0.62, lo: 0.34 },
    { base: 0.68, hi: 0.88, lo: 0.54 },
    { base: 0.56, hi: 0.72, lo: 0.42 },
    { base: 0.84, hi: 0.98, lo: 0.66, peak: true },
    { base: 0.62, hi: 0.78, lo: 0.48 },
    { base: 0.74, hi: 0.9, lo: 0.58 },
  ];

  const sparkA = "M2 62 L32 52 L64 56 L96 38 L128 42 L160 26 L192 28 L224 16";
  const sparkB = "M2 58 L32 46 L64 51 L96 32 L128 46 L160 21 L192 31 L224 19";

  return (
    <div className={styles.capVisualInner}>
      <div className={styles.capMiniHead}>
        <span className={styles.capMiniTitle}>Conformal 80% CI · live SLA tail &amp; hub load</span>
        <span className={styles.capMiniChipForest}>
          <PulseBeacon tone="ok" size="xs" />
          94.8% on-time
        </span>
      </div>
      <div className={styles.capVisGrid}>
        <svg
          viewBox="0 0 232 90"
          className={styles.capSparkSvg}
          fill="none"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="capSlaFillLive" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#439784" stopOpacity="0.34" />
              <stop offset="100%" stopColor="#439784" stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {/* Reference SLA target dashed line */}
          <line
            x1="0"
            y1="30"
            x2="230"
            y2="30"
            stroke="#cc9430"
            strokeOpacity="0.65"
            strokeWidth="1.2"
            strokeDasharray="4 4"
          />
          <text x="2" y="24" fontSize="8" fontWeight="700" fill="#8c5c08">SLA 10m</text>

          {/* Oscillating shaded area under conformal sparkline */}
          <motion.path
            d={`${sparkA} L224 84 L2 84 Z`}
            fill="url(#capSlaFillLive)"
            animate={
              reduced
                ? undefined
                : {
                    d: [
                      `${sparkA} L224 84 L2 84 Z`,
                      `${sparkB} L224 84 L2 84 Z`,
                      `${sparkA} L224 84 L2 84 Z`,
                    ],
                  }
            }
            transition={{ duration: 4.4, repeat: Infinity, ease: "easeInOut" }}
          />

          {/* Oscillating main sparkline */}
          <motion.path
            d={sparkA}
            stroke="#192c26"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            animate={
              reduced
                ? undefined
                : { d: [sparkA, sparkB, sparkA] }
            }
            transition={{ duration: 4.4, repeat: Infinity, ease: "easeInOut" }}
          />

          {/* Live pulse marker at the tail */}
          <motion.circle
            cx="224"
            cy="16"
            r="5"
            fill="#e5ad48"
            stroke="#192c26"
            strokeWidth="2"
            animate={
              reduced
                ? undefined
                : { cy: [16, 19, 16], scale: [1, 1.24, 1] }
            }
            transition={{ duration: 4.4, repeat: Infinity, ease: "easeInOut" }}
          />
        </svg>

        <div className={styles.capMiniBarsWrap} aria-hidden="true">
          <div className={styles.capMiniBarsLabel}>
            <span>P90</span>
            <span>10.4m</span>
          </div>
          <div className={styles.capMiniBars}>
            {barTargets.map((bar, i) => (
              <motion.span
                key={i}
                className={`${styles.capMiniBar} ${bar.peak ? styles.capMiniBarPeak : ""}`}
                initial={{ scaleY: bar.base }}
                animate={
                  reduced
                    ? { scaleY: bar.base }
                    : { scaleY: [bar.lo, bar.hi, bar.lo] }
                }
                transition={
                  reduced
                    ? { duration: 0 }
                    : {
                        duration: 2.8 + (i % 3) * 0.65,
                        delay: i * 0.22,
                        repeat: Infinity,
                        ease: "easeInOut",
                      }
                }
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function LandingCapabilities() {
  const reduced = Boolean(useReducedMotion());
  const section = useRef<HTMLElement>(null);
  const inView = useInView(section, { margin: "100px 0px" });
  const staticCharts = reduced || !inView;

  return (
    <section ref={section} id="capabilities" className={styles.capabilities}>
      <div className={styles.wrap}>
        <div className={styles.capHeaderRow}>
          <div>
            <p className={styles.sectionEyebrow}>
              <PulseBeacon tone="pulse" size="xs" />
              Built for real-world logistics
            </p>
            <h2 className={styles.sectionHeading}>
              Delivery is more than just <em>distance.</em>
            </h2>
          </div>
          <p className={styles.capHeaderNote}>
            Every hub, rider wave, weather cap and SLA confidence band executes inside
            one live closed-loop engine — visible down to the millisecond.
          </p>
        </div>

        <div className={styles.bentoGrid}>
          {CAPABILITIES.map(
            ({ id, index, span, title, description, badge, tags, spotlightColor, borderGlow, Icon }, i) => (
              <motion.div
                key={id}
                className={`${styles.capMotionCell} ${
                  span === "wide" ? styles.bentoWide : styles.bentoCompact
                }`}
                initial={reduced ? { opacity: 1, y: 0 } : { opacity: 0, y: 26 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, amount: 0.2 }}
                transition={{
                  duration: reduced ? 0 : 0.62,
                  delay: reduced ? 0 : i * 0.08,
                  ease: EASE_OUT,
                }}
              >
                <SpotlightCard
                  spotlightColor={spotlightColor}
                  borderGlow={borderGlow}
                  tiltDeg={4}
                  className={`${styles.capSpotlight} ${styles[`capCard_${id}`]}`}
                >
                  <div className={styles.capTopRow}>
                    <span className={styles.capIconWrap} aria-hidden="true">
                      <Icon size={20} strokeWidth={1.9} />
                    </span>
                    <div className={styles.capTopMeta}>
                      <span className={styles.capIndexLabel}>{index}</span>
                      <span className={styles.capBadge}>{badge}</span>
                    </div>
                  </div>

                  <h3 className={styles.capTitle}>{title}</h3>
                  <p className={styles.capDesc}>{description}</p>

                  <div key={String(staticCharts)} className={styles.capVisualSlot}>
                    {id === "fulfilment" && <FulfilmentVisual reduced={staticCharts} />}
                    {id === "dispatch" && <DispatchVisual reduced={staticCharts} />}
                    {id === "recovery" && <RecoveryVisual reduced={staticCharts} />}
                    {id === "visibility" && <VisibilityVisual reduced={staticCharts} />}
                  </div>

                  <div className={styles.capFooterRow}>
                    <div className={styles.capTags}>
                      <span>{tags[0]}</span>
                      <span>{tags[1]}</span>
                    </div>
                    <span className={styles.capLiveIndicator}>Live feed</span>
                  </div>
                </SpotlightCard>
              </motion.div>
            )
          )}
        </div>
      </div>
    </section>
  );
}
