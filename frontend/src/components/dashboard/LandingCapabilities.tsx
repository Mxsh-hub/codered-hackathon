"use client";

import { motion, useReducedMotion } from "framer-motion";
import { ChartNoAxesCombined, CloudRain, Route, Warehouse } from "lucide-react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { useCallback, useRef } from "react";
import styles from "./Landing.module.css";

interface CapabilityCardData {
  id: "fulfilment" | "dispatch" | "recovery" | "visibility";
  title: string;
  description: string;
  badge: string;
  tags: [string, string];
  Icon: typeof Warehouse;
}

const CAPABILITIES: CapabilityCardData[] = [
  {
    id: "fulfilment",
    title: "Intelligent fulfilment",
    description:
      "Balance dark-store stock, picking queues and cold-chain shelves before orders hit bottlenecks.",
    badge: "DS-1 .. DS-5",
    tags: ["FEFO bins", "Pick capacity"],
    Icon: Warehouse,
  },
  {
    id: "dispatch",
    title: "Smarter dispatch",
    description:
      "Synchronize rider availability, batched waves and live EV routing in every 3.3 ms dispatch tick.",
    badge: "3.3 ms tick",
    tags: ["Wave routing", "EV fleet"],
    Icon: Route,
  },
  {
    id: "recovery",
    title: "Adaptive recovery",
    description:
      "Detect stock-outs and monsoon slowdowns early, then trigger O(1) cross-store failover automatically.",
    badge: "O(1) failover",
    tags: ["Stock-out swap", "Weather cap"],
    Icon: CloudRain,
  },
  {
    id: "visibility",
    title: "Operational visibility",
    description:
      "Track conformal ETA intervals, SLA tails and hub workload balance across one calm command surface.",
    badge: "P90 · 10.4m",
    tags: ["Conformal ETA", "Live SLA"],
    Icon: ChartNoAxesCombined,
  },
];

function FulfilmentVisual({ reduced }: { reduced: boolean }) {
  const bins = [
    { label: "Ambient", temp: "22°C", fill: 84, color: "#439784" },
    { label: "Chilled", temp: "4°C", fill: 68, color: "#477d85" },
    { label: "Frozen", temp: "-18°C", fill: 91, color: "#202d29" },
  ];

  return (
    <div className={styles.capVisualInner}>
      <div className={styles.capMiniHead}>
        <span className={styles.capMiniTitle}>Zone stock &amp; thermal cap</span>
        <span className={styles.capMiniChipOk}>Balanced</span>
      </div>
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
                initial={reduced ? { scaleX: bin.fill / 100 } : { scaleX: 0.12 }}
                whileInView={{ scaleX: bin.fill / 100 }}
                viewport={{ once: true, amount: 0.5 }}
                transition={{
                  duration: reduced ? 0 : 0.9,
                  delay: reduced ? 0 : 0.1 + i * 0.12,
                  ease: [0.22, 1, 0.36, 1],
                }}
              />
            </div>
            <span className={styles.capMeterVal}>{bin.fill}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function DispatchVisual({ reduced }: { reduced: boolean }) {
  return (
    <div className={styles.capVisualInner}>
      <div className={styles.capMiniHead}>
        <span className={styles.capMiniTitle}>Active rider wave</span>
        <span className={styles.capMiniChipAmber}>12 paired</span>
      </div>
      <svg
        viewBox="0 0 240 84"
        className={styles.capSvg}
        fill="none"
        aria-hidden="true"
      >
        {/* Subtle concentric dispatch pulse around hub */}
        <circle cx="34" cy="44" r="14" stroke="#e5ad48" strokeOpacity="0.4" strokeWidth="1.2" />
        <circle cx="34" cy="44" r="24" stroke="#e5ad48" strokeOpacity="0.2" strokeWidth="1" strokeDasharray="3 4" />

        {/* Base guide curves */}
        <path
          d="M34 44 C 88 12, 146 12, 206 20"
          stroke="#202d29"
          strokeOpacity="0.16"
          strokeWidth="2"
          strokeDasharray="3 4"
        />
        <path
          d="M34 44 C 98 44, 142 40, 214 48"
          stroke="#202d29"
          strokeOpacity="0.16"
          strokeWidth="2"
          strokeDasharray="3 4"
        />
        <path
          d="M34 44 C 88 76, 142 74, 198 68"
          stroke="#202d29"
          strokeOpacity="0.16"
          strokeWidth="2"
          strokeDasharray="3 4"
        />

        {/* Animated active routes */}
        <motion.path
          d="M34 44 C 88 12, 146 12, 206 20"
          stroke="#cc9430"
          strokeWidth="2.4"
          strokeLinecap="round"
          initial={reduced ? { pathLength: 1 } : { pathLength: 0 }}
          whileInView={{ pathLength: 1 }}
          viewport={{ once: true, amount: 0.45 }}
          transition={{ duration: reduced ? 0 : 1.0, ease: [0.22, 1, 0.36, 1] }}
        />
        <motion.path
          d="M34 44 C 98 44, 142 40, 214 48"
          stroke="#439784"
          strokeWidth="2.4"
          strokeLinecap="round"
          initial={reduced ? { pathLength: 1 } : { pathLength: 0 }}
          whileInView={{ pathLength: 1 }}
          viewport={{ once: true, amount: 0.45 }}
          transition={{ duration: reduced ? 0 : 1.1, delay: reduced ? 0 : 0.14, ease: [0.22, 1, 0.36, 1] }}
        />
        <motion.path
          d="M34 44 C 88 76, 142 74, 198 68"
          stroke="#477d85"
          strokeWidth="2"
          strokeLinecap="round"
          initial={reduced ? { pathLength: 1 } : { pathLength: 0 }}
          whileInView={{ pathLength: 1 }}
          viewport={{ once: true, amount: 0.45 }}
          transition={{ duration: reduced ? 0 : 1.15, delay: reduced ? 0 : 0.25, ease: [0.22, 1, 0.36, 1] }}
        />

        {/* Travelling rider dots */}
        {!reduced ? (
          <>
            <circle r="4" fill="#e5ad48" stroke="#ffffff" strokeWidth="1.5">
              <animateMotion
                dur="3.4s"
                repeatCount="indefinite"
                path="M34 44 C 88 12, 146 12, 206 20"
              />
            </circle>
            <circle r="4" fill="#439784" stroke="#ffffff" strokeWidth="1.5">
              <animateMotion
                dur="4.1s"
                begin="0.9s"
                repeatCount="indefinite"
                path="M34 44 C 98 44, 142 40, 214 48"
              />
            </circle>
            <circle r="3.5" fill="#477d85" stroke="#ffffff" strokeWidth="1.5">
              <animateMotion
                dur="4.6s"
                begin="1.6s"
                repeatCount="indefinite"
                path="M34 44 C 88 76, 142 74, 198 68"
              />
            </circle>
          </>
        ) : null}

        {/* Origin hub */}
        <circle cx="34" cy="44" r="7" fill="#202d29" />
        <circle cx="34" cy="44" r="3" fill="#e5ad48" />

        {/* Destination rider nodes */}
        <circle cx="206" cy="20" r="4.5" fill="#ffffff" stroke="#cc9430" strokeWidth="2.5" />
        <circle cx="214" cy="48" r="4.5" fill="#ffffff" stroke="#439784" strokeWidth="2.5" />
        <circle cx="198" cy="68" r="4.5" fill="#ffffff" stroke="#477d85" strokeWidth="2.5" />
      </svg>
    </div>
  );
}

function RecoveryVisual({ reduced }: { reduced: boolean }) {
  return (
    <div className={styles.capVisualInner}>
      <div className={styles.capMiniHead}>
        <span className={styles.capMiniTitle}>Failover detour path</span>
        <span className={styles.capMiniChipTeal}>Rerouted</span>
      </div>
      <svg
        viewBox="0 0 240 84"
        className={styles.capSvg}
        fill="none"
        aria-hidden="true"
      >
        {/* Subtle slanted rain ticks */}
        <g stroke="#477d85" strokeOpacity="0.22" strokeWidth="1.3" strokeLinecap="round">
          <line x1="76" y1="6" x2="70" y2="20" className={reduced ? "" : styles.capRainTick} />
          <line x1="128" y1="10" x2="122" y2="24" className={reduced ? "" : styles.capRainTickAlt} />
          <line x1="172" y1="4" x2="166" y2="18" className={reduced ? "" : styles.capRainTick} />
          <line x1="104" y1="54" x2="98" y2="68" className={reduced ? "" : styles.capRainTickAlt} />
        </g>

        {/* Blocked direct path (terracotta dashed) */}
        <path
          d="M28 42 L 210 26"
          stroke="#bf6852"
          strokeOpacity="0.58"
          strokeWidth="2"
          strokeDasharray="4 5"
        />
        <circle cx="112" cy="34.5" r="7" fill="#f2ded9" stroke="#bf6852" strokeWidth="1.6" />
        <path d="M109 31.5 L 115 37.5 M115 31.5 L 109 37.5" stroke="#bf6852" strokeWidth="1.6" strokeLinecap="round" />

        {/* Live O(1) detour arc through DS-2 */}
        <motion.path
          d="M28 42 Q 92 84, 134 62 T 210 26"
          stroke="#439784"
          strokeWidth="3"
          strokeLinecap="round"
          initial={reduced ? { pathLength: 1 } : { pathLength: 0 }}
          whileInView={{ pathLength: 1 }}
          viewport={{ once: true, amount: 0.45 }}
          transition={{ duration: reduced ? 0 : 1.2, ease: [0.22, 1, 0.36, 1] }}
        />

        {!reduced ? (
          <circle r="4.2" fill="#e5ad48" stroke="#ffffff" strokeWidth="1.5">
            <animateMotion
              dur="3.6s"
              repeatCount="indefinite"
              path="M28 42 Q 92 84, 134 62 T 210 26"
            />
          </circle>
        ) : null}

        {/* Nodes */}
        <circle cx="28" cy="42" r="6" fill="#bf6852" stroke="#ffffff" strokeWidth="2" />
        <circle cx="122" cy="65" r="6" fill="#439784" stroke="#ffffff" strokeWidth="2" />
        <circle cx="210" cy="26" r="6" fill="#202d29" stroke="#ffffff" strokeWidth="2" />

        <text x="16" y="62" fontSize="8.5" fontWeight="600" fill="#8c3d29">DS-1</text>
        <text x="110" y="80" fontSize="8.5" fontWeight="600" fill="#2c5b62">DS-2</text>
        <text x="194" y="15" fontSize="8.5" fontWeight="600" fill="#192c26">Drop</text>
      </svg>
    </div>
  );
}

function VisibilityVisual({ reduced }: { reduced: boolean }) {
  const barHeights = [38, 52, 64, 46, 72];
  return (
    <div className={styles.capVisualInner}>
      <div className={styles.capMiniHead}>
        <span className={styles.capMiniTitle}>SLA tail &amp; hub balance</span>
        <span className={styles.capMiniChipForest}>94.8% on-time</span>
      </div>
      <div className={styles.capVisGrid}>
        <svg
          viewBox="0 0 156 70"
          className={styles.capSparkSvg}
          fill="none"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="capSlaFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#439784" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#439784" stopOpacity="0" />
            </linearGradient>
          </defs>
          {/* Reference SLA target dashed line */}
          <line
            x1="0"
            y1="26"
            x2="150"
            y2="26"
            stroke="#cc9430"
            strokeOpacity="0.55"
            strokeWidth="1"
            strokeDasharray="3 3"
          />
          <motion.path
            d="M2 52 L24 46 L46 49 L68 35 L92 38 L114 23 L144 17 L144 66 L2 66 Z"
            fill="url(#capSlaFill)"
            initial={reduced ? { opacity: 1 } : { opacity: 0 }}
            whileInView={{ opacity: 1 }}
            viewport={{ once: true, amount: 0.45 }}
            transition={{ duration: reduced ? 0 : 0.7, delay: reduced ? 0 : 0.35 }}
          />
          <motion.path
            d="M2 52 L24 46 L46 49 L68 35 L92 38 L114 23 L144 17"
            stroke="#202d29"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            initial={reduced ? { pathLength: 1 } : { pathLength: 0 }}
            whileInView={{ pathLength: 1 }}
            viewport={{ once: true, amount: 0.45 }}
            transition={{ duration: reduced ? 0 : 1.05, ease: [0.22, 1, 0.36, 1] }}
          />
          <circle cx="144" cy="17" r="4.5" fill="#e5ad48" stroke="#202d29" strokeWidth="1.8" />
        </svg>
        <div className={styles.capMiniBars} aria-hidden="true">
          {barHeights.map((h, i) => (
            <motion.span
              key={i}
              className={styles.capMiniBar}
              initial={reduced ? { scaleY: h / 100 } : { scaleY: 0.15 }}
              whileInView={{ scaleY: h / 100 }}
              viewport={{ once: true, amount: 0.45 }}
              transition={{
                duration: reduced ? 0 : 0.65,
                delay: reduced ? 0 : 0.12 + i * 0.08,
                ease: [0.22, 1, 0.36, 1],
              }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

export function LandingCapabilities() {
  const reduced = Boolean(useReducedMotion());
  const cardRefs = useRef<(HTMLElement | null)[]>([]);

  const handlePointerMove = useCallback(
    (index: number) => (e: ReactPointerEvent<HTMLElement>) => {
      if (reduced || e.pointerType === "touch") return;
      const el = cardRefs.current[index];
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const px = (e.clientX - rect.left) / rect.width;
      const py = (e.clientY - rect.top) / rect.height;
      const rx = (0.5 - py) * 7.5;
      const ry = (px - 0.5) * 8.5;
      el.style.setProperty("--rx", `${rx.toFixed(2)}deg`);
      el.style.setProperty("--ry", `${ry.toFixed(2)}deg`);
      el.style.setProperty("--mx", `${(px * 100).toFixed(1)}%`);
      el.style.setProperty("--my", `${(py * 100).toFixed(1)}%`);
    },
    [reduced]
  );

  const handlePointerLeave = useCallback(
    (index: number) => () => {
      const el = cardRefs.current[index];
      if (!el) return;
      el.style.setProperty("--rx", "0deg");
      el.style.setProperty("--ry", "0deg");
      el.style.setProperty("--mx", "50%");
      el.style.setProperty("--my", "80%");
    },
    []
  );

  return (
    <section id="capabilities" className={styles.capabilities}>
      <div className={styles.wrap}>
        <p className={styles.sectionEyebrow}>Built for real-world logistics</p>
        <h2 className={styles.sectionHeading}>
          Delivery is more than just <em>distance.</em>
        </h2>

        <div className={styles.grid}>
          {CAPABILITIES.map(({ id, title, description, badge, tags, Icon }, index) => (
            <motion.article
              key={id}
              ref={(el) => {
                cardRefs.current[index] = el;
              }}
              className={`${styles.capCard} ${styles[`capCard_${id}`]}`}
              onPointerMove={handlePointerMove(index)}
              onPointerLeave={handlePointerLeave(index)}
              initial={reduced ? { opacity: 1, y: 0 } : { opacity: 0, y: 22 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: 0.25 }}
              transition={{
                duration: reduced ? 0 : 0.55,
                delay: reduced ? 0 : index * 0.08,
                ease: [0.22, 1, 0.36, 1],
              }}
            >
              <div className={styles.capTopRow}>
                <span className={styles.capIconWrap} aria-hidden="true">
                  <Icon size={20} strokeWidth={1.9} />
                </span>
                <span className={styles.capBadge}>{badge}</span>
              </div>

              <h3 className={styles.capTitle}>{title}</h3>
              <p className={styles.capDesc}>{description}</p>

              <div className={styles.capVisualSlot}>
                {id === "fulfilment" && <FulfilmentVisual reduced={reduced} />}
                {id === "dispatch" && <DispatchVisual reduced={reduced} />}
                {id === "recovery" && <RecoveryVisual reduced={reduced} />}
                {id === "visibility" && <VisibilityVisual reduced={reduced} />}
              </div>

              <div className={styles.capTags}>
                <span>{tags[0]}</span>
                <span>{tags[1]}</span>
              </div>
            </motion.article>
          ))}
        </div>
      </div>
    </section>
  );
}
