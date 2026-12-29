"use client";

import {
  motion,
  useInView,
  useMotionValueEvent,
  useScroll,
  useSpring,
  useTransform,
} from "framer-motion";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { ArrowDown, CheckCircle2, Radio, Route, ShieldCheck, TriangleAlert, Truck } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";

interface StoryChapter {
  num: string;
  label: string;
  title: string;
  copy: string;
  metricLabel: string;
  metricValue: string;
  accentHex: string;
  accentSoft: string;
  glowColor: string;
  threshold: number;
  Icon: typeof TriangleAlert;
}

const CHAPTERS: StoryChapter[] = [
  {
    num: "01",
    label: "Disruption detected",
    title: "Stockout detected",
    copy: "A single SKU drops to zero at DS-1 Koramangala during peak evening surge.",
    metricLabel: "SKU #4092 · DS-1",
    metricValue: "QTY 0 · 0.0ms ALERT",
    accentHex: "#bf6852",
    accentSoft: "rgba(191, 104, 82, 0.16)",
    glowColor: "rgba(191, 104, 82, 0.24)",
    threshold: 0.0,
    Icon: TriangleAlert,
  },
  {
    num: "02",
    label: "Scoring engine",
    title: "Alternate hub selected",
    copy: "Hysteresis router scores all 5 hubs in 1.3ms, locking DS-2 HSR with zero thrash.",
    metricLabel: "Router decision",
    metricValue: "1.3ms · DS-2 LOCKED",
    accentHex: "#e5ad48",
    accentSoft: "rgba(229, 173, 72, 0.16)",
    glowColor: "rgba(229, 173, 72, 0.24)",
    threshold: 0.2,
    Icon: Radio,
  },
  {
    num: "03",
    label: "Failover graph",
    title: "Orders re-routed",
    copy: "Active baskets pivot onto the failover graph with O(1) SKU substitution options.",
    metricLabel: "Basket protection",
    metricValue: "O(1) SWAP · 0 CANCEL",
    accentHex: "#439784",
    accentSoft: "rgba(67, 151, 132, 0.18)",
    glowColor: "rgba(67, 151, 132, 0.26)",
    threshold: 0.4,
    Icon: Route,
  },
  {
    num: "04",
    label: "Batch optimizer",
    title: "Rider reassigned",
    copy: "HiGHS MILP pairs nearby EV riders into compliant micro-batches with bearing synergy.",
    metricLabel: "Fleet assignment",
    metricValue: "EV-14 · 2-STOP SYNERGY",
    accentHex: "#c9ddd2",
    accentSoft: "rgba(201, 221, 210, 0.14)",
    glowColor: "rgba(113, 143, 112, 0.24)",
    threshold: 0.6,
    Icon: Truck,
  },
  {
    num: "05",
    label: "SLA safeguarded",
    title: "Delivery restored",
    copy: "Conformal 80% CI holds tight — customer doorstep arrival restored inside SLA.",
    metricLabel: "Conformal guarantee",
    metricValue: "4.2m · CI [3.8–4.9m]",
    accentHex: "#f5c869",
    accentSoft: "rgba(245, 200, 105, 0.18)",
    glowColor: "rgba(245, 200, 105, 0.24)",
    threshold: 0.8,
    Icon: ShieldCheck,
  },
];

interface NodeCoord {
  id: string;
  code: string;
  name: string;
  x: number;
  y: number;
  score: string;
}

const HUBS: NodeCoord[] = [
  { id: "ds-1", code: "DS-1", name: "Koramangala", x: 146, y: 212, score: "0 SKU" },
  { id: "ds-2", code: "DS-2", name: "HSR Layout", x: 258, y: 368, score: "0.94" },
  { id: "ds-3", code: "DS-3", name: "Indiranagar", x: 288, y: 112, score: "0.61" },
  { id: "ds-4", code: "DS-4", name: "BTM Layout", x: 96, y: 358, score: "0.53" },
  { id: "ds-5", code: "DS-5", name: "Bellandur", x: 472, y: 326, score: "0.72" },
];

const CUSTOMER = { x: 518, y: 158 };

// Control points for quadratic Bezier paths (all strictly finite)
const PRIMARY_CTRL = { x: 326, y: 96 }; // DS-1 -> Customer (blocked)
const RELAY_CTRL = { x: 174, y: 312 }; // DS-1 -> DS-2
const RESCUE_CTRL = { x: 416, y: 316 }; // DS-2 -> Customer

const DS1 = HUBS[0];
const DS2 = HUBS[1];

function safeN(v: number, fallback = 0): number {
  return Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, safeN(v, 0)));
}

function evalQuad(
  p0: { x: number; y: number },
  pc: { x: number; y: number },
  p1: { x: number; y: number },
  tRaw: number
): { x: number; y: number; deg: number } {
  const t = clamp01(tRaw);
  const inv = 1 - t;
  const x = safeN(inv * inv * p0.x + 2 * inv * t * pc.x + t * t * p1.x, p0.x);
  const y = safeN(inv * inv * p0.y + 2 * inv * t * pc.y + t * t * p1.y, p0.y);
  const dx = 2 * inv * (pc.x - p0.x) + 2 * t * (p1.x - pc.x);
  const dy = 2 * inv * (pc.y - p0.y) + 2 * t * (p1.y - pc.y);
  const deg = safeN((Math.atan2(dy, dx) * 180) / Math.PI, 0);
  return { x, y, deg };
}

function buildQuadPath(
  p0: { x: number; y: number },
  pc: { x: number; y: number },
  p1: { x: number; y: number }
): string {
  return `M ${safeN(p0.x)} ${safeN(p0.y)} Q ${safeN(pc.x)} ${safeN(pc.y)} ${safeN(p1.x)} ${safeN(p1.y)}`;
}

const PRIMARY_PATH = buildQuadPath(DS1, PRIMARY_CTRL, CUSTOMER);
const RELAY_PATH = buildQuadPath(DS1, RELAY_CTRL, DS2);
const RESCUE_PATH = buildQuadPath(DS2, RESCUE_CTRL, CUSTOMER);

const CITY_BLOCKS: Array<{ x: number; y: number; w: number; h: number; op: number }> = [
  { x: 186, y: 162, w: 34, h: 24, op: 0.11 },
  { x: 230, y: 194, w: 46, h: 30, op: 0.08 },
  { x: 312, y: 166, w: 58, h: 36, op: 0.1 },
  { x: 388, y: 186, w: 42, h: 28, op: 0.09 },
  { x: 294, y: 242, w: 52, h: 34, op: 0.12 },
  { x: 358, y: 256, w: 44, h: 26, op: 0.08 },
  { x: 192, y: 268, w: 38, h: 28, op: 0.09 },
  { x: 336, y: 318, w: 56, h: 32, op: 0.1 },
  { x: 420, y: 262, w: 36, h: 24, op: 0.07 },
  { x: 122, y: 284, w: 32, h: 24, op: 0.08 },
  { x: 386, y: 108, w: 46, h: 26, op: 0.08 },
  { x: 204, y: 332, w: 28, h: 20, op: 0.09 },
];

const STANDBY_EDGES: Array<[number, number]> = [
  [0, 2],
  [0, 3],
  [1, 3],
  [1, 4],
  [2, 4],
  [2, 3],
];

const CHAPTER_LABELS_FOR_JUMP = [
  { idx: 0, targetProgress: 0.06, title: "Jump to 01 Stockout detected" },
  { idx: 1, targetProgress: 0.28, title: "Jump to 02 Alternate hub selected" },
  { idx: 2, targetProgress: 0.49, title: "Jump to 03 Orders re-routed" },
  { idx: 3, targetProgress: 0.70, title: "Jump to 04 Rider reassigned" },
  { idx: 4, targetProgress: 0.94, title: "Jump to 05 Delivery restored" },
];

function ReducedMotionStory() {
  return (
    <section
      aria-label="Rapid Flow live recovery story"
      className="relative overflow-hidden bg-gradient-to-b from-[#0f1a16] to-[#172520] px-6 py-20 text-[#faf9f4] sm:px-10"
    >
      <div className="mx-auto max-w-6xl">
        <div className="mb-12 max-w-2xl">
          <p className="inline-flex items-center gap-2 rounded-full border border-[#c9ddd2]/20 bg-[#192c26]/80 px-3.5 py-1 text-xs font-semibold uppercase tracking-[0.14em] text-[#e5ad48]">
            <span className="h-2 w-2 rounded-full bg-[#e5ad48]" aria-hidden="true" />
            Failover recovery trace
          </p>
          <h2 className="mt-4 font-[family-name:var(--font-display)] text-3xl font-semibold tracking-tight text-[#faf9f4] sm:text-5xl">
            From zero stock to doorstep arrival in five deterministic steps.
          </h2>
        </div>

        <div className="grid gap-10 lg:grid-cols-[1.05fr_1fr] lg:items-center">
          <ol className="space-y-4">
            {CHAPTERS.map((ch) => {
              const Icon = ch.Icon;
              return (
                <li
                  key={ch.num}
                  className="flex gap-4 rounded-2xl border border-[#c9ddd2]/15 bg-[#192c26]/65 p-5"
                >
                  <div
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/10 font-[family-name:var(--font-display)] text-sm font-bold tabular-nums"
                    style={{ background: ch.accentSoft, color: ch.accentHex }}
                  >
                    {ch.num}
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Icon size={15} style={{ color: ch.accentHex }} aria-hidden="true" />
                      <h3 className="font-[family-name:var(--font-display)] text-lg font-semibold text-[#faf9f4]">
                        {ch.title}
                      </h3>
                    </div>
                    <p className="mt-1 text-sm leading-relaxed text-[#d1dbd5]/85">{ch.copy}</p>
                    <p
                      className="mt-2 font-mono text-[11px] font-medium uppercase tracking-[0.08em] tabular-nums"
                      style={{ color: ch.accentHex }}
                    >
                      {ch.metricValue}
                    </p>
                  </div>
                </li>
              );
            })}
          </ol>

          <div className="rounded-3xl border border-[#c9ddd2]/15 bg-[#121f1a]/85 p-5 shadow-2xl">
            <svg viewBox="0 0 640 460" className="h-auto w-full" role="img" aria-label="SE Bengaluru failover topology schematic">
              <defs>
                <linearGradient id="rmFailoverGrad" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stopColor="#e5ad48" />
                  <stop offset="45%" stopColor="#439784" />
                  <stop offset="100%" stopColor="#f5c869" />
                </linearGradient>
              </defs>
              {CITY_BLOCKS.map((b, i) => (
                <rect key={i} x={b.x} y={b.y} width={b.w} height={b.h} rx="6" fill="#c9ddd2" fillOpacity={b.op} />
              ))}
              <path d={PRIMARY_PATH} fill="none" stroke="#bf6852" strokeOpacity="0.6" strokeWidth="2.5" strokeDasharray="7 7" />
              <path d={RELAY_PATH} fill="none" stroke="#e5ad48" strokeWidth="3.5" strokeLinecap="round" />
              <path d={RESCUE_PATH} fill="none" stroke="url(#rmFailoverGrad)" strokeWidth="4.5" strokeLinecap="round" />
              {HUBS.map((h) => (
                <g key={h.id}>
                  <circle
                    cx={h.x}
                    cy={h.y}
                    r={h.id === "ds-2" ? 13 : 9}
                    fill={h.id === "ds-1" ? "#bf6852" : h.id === "ds-2" ? "#f5c869" : "#439784"}
                    stroke="#0f1a16"
                    strokeWidth="3"
                  />
                  <text x={h.x} y={h.y + 26} textAnchor="middle" fill="#faf9f4" fontSize="11" fontWeight="700">
                    {h.code}
                  </text>
                </g>
              ))}
              <circle cx={CUSTOMER.x} cy={CUSTOMER.y} r="15" fill="#718f70" fillOpacity="0.28" />
              <circle cx={CUSTOMER.x} cy={CUSTOMER.y} r="10" fill="#f5c869" stroke="#0f1a16" strokeWidth="3" />
              <text x={CUSTOMER.x} y={CUSTOMER.y - 22} textAnchor="middle" fill="#f5c869" fontSize="11" fontWeight="700">
                SLA SAFE · 4.2m
              </text>
            </svg>
          </div>
        </div>
      </div>
    </section>
  );
}

export function ScrollStorySection() {
  return useReducedMotion() ? <ReducedMotionStory /> : <AnimatedScrollStory />;
}

function AnimatedScrollStory() {
  const containerRef = useRef<HTMLDivElement>(null);
  const storyVisible = useInView(containerRef);
  const [activeIdx, setActiveIdx] = useState(0);

  // Direct DOM refs for silky 60fps EV pod, comet trail & progress telemetry readout
  const podGroupRef = useRef<SVGGElement>(null);
  const trailRefs = useRef<Array<SVGCircleElement | null>>([]);
  const pctTextRef = useRef<HTMLSpanElement>(null);
  const slaBadgeRef = useRef<SVGGElement>(null);

  const { scrollYProgress } = useScroll({
    target: containerRef,
    offset: ["start start", "end end"],
  });

  const smoothProgress = useSpring(scrollYProgress, {
    stiffness: 112,
    damping: 26,
    restDelta: 0.001,
  });

  // Scroll-mapped continuous visual transforms (all top-level hooks)
  const spineScaleY = useTransform(smoothProgress, [0, 1], [0.04, 1]);
  const glowWarmOpacity = useTransform(smoothProgress, [0, 0.2, 0.38, 0.72, 0.9, 1], [0.1, 0.85, 0.28, 0.22, 0.85, 0.92]);
  const glowTealOpacity = useTransform(smoothProgress, [0, 0.28, 0.55, 0.82, 1], [0.12, 0.25, 0.92, 0.76, 0.45]);
  const glowAlarmOpacity = useTransform(smoothProgress, [0, 0.12, 0.28, 0.45], [0.95, 0.9, 0.28, 0.08]);

  // Schematic phase opacities & path drawing
  const shockOpacity = useTransform(smoothProgress, [0, 0.05, 0.2, 0.34], [0.95, 1, 0.9, 0.18]);
  const primaryBlockedOpacity = useTransform(smoothProgress, [0, 0.14, 0.3, 0.5], [0.95, 0.88, 0.52, 0.28]);
  const skuTagOpacity = useTransform(smoothProgress, [0.0, 0.06, 0.2, 0.32], [1, 1, 0.9, 0]);
  const radarOpacity = useTransform(smoothProgress, [0.15, 0.24, 0.4, 0.52], [0, 0.95, 0.95, 0.1]);
  const radarPath = useTransform(smoothProgress, [0.16, 0.34], [0, 1]);
  const ds2LockOpacity = useTransform(smoothProgress, [0.22, 0.3, 1], [0, 1, 1]);
  const ds2LockScale = useTransform(smoothProgress, [0.22, 0.32, 0.4], [1.45, 1.0, 1.06]);
  const relayDraw = useTransform(smoothProgress, [0.36, 0.49], [0, 1]);
  const rescueDraw = useTransform(smoothProgress, [0.43, 0.62], [0, 1]);
  const failoverGlowOp = useTransform(smoothProgress, [0.38, 0.48, 1], [0, 0.65, 0.55]);
  const swapBadgeOp = useTransform(smoothProgress, [0.46, 0.54, 0.82, 0.95], [0, 1, 1, 0.55]);
  const riderVisibleOp = useTransform(smoothProgress, [0.56, 0.61, 0.88, 0.96], [0, 1, 1, 0.85]);
  const burstOpacity = useTransform(smoothProgress, [0.78, 0.86, 1], [0, 1, 1]);
  const burstScale = useTransform(smoothProgress, [0.78, 0.9, 1], [0.55, 1.15, 1.05]);
  const checkDraw = useTransform(smoothProgress, [0.81, 0.91], [0, 1]);
  const hintOpacity = useTransform(smoothProgress, [0, 0.18, 0.82, 0.92], [0.95, 0.72, 0.4, 0]);
  const bgParallaxY = useTransform(smoothProgress, [0, 1], [16, -24]);

  useMotionValueEvent(smoothProgress, "change", (latest) => {
    const p = clamp01(latest);

    // Only update React state on chapter boundary crossings
    const nextIdx = p < 0.2 ? 0 : p < 0.4 ? 1 : p < 0.6 ? 2 : p < 0.8 ? 3 : 4;
    if (nextIdx !== activeIdx) {
      setActiveIdx(nextIdx);
    }

    if (pctTextRef.current) {
      pctTextRef.current.textContent = `${Math.round(p * 100)}%`;
    }

    // Drive EV rider pod & 6-bead comet trail along the DS-2 -> Customer rescue Bezier smoothly (0.58..0.85)
    const riderT = clamp01((p - 0.58) / 0.27);
    const podPt = evalQuad(DS2, RESCUE_CTRL, CUSTOMER, riderT);
    if (podGroupRef.current) {
      podGroupRef.current.setAttribute(
        "transform",
        `translate(${podPt.x.toFixed(1)}, ${podPt.y.toFixed(1)}) rotate(${podPt.deg.toFixed(1)})`
      );
    }
    for (let i = 0; i < 6; i++) {
      const bead = trailRefs.current[i];
      if (!bead) continue;
      const bt = clamp01(riderT - (i + 1) * 0.038);
      const pt = evalQuad(DS2, RESCUE_CTRL, CUSTOMER, bt);
      bead.setAttribute("cx", pt.x.toFixed(1));
      bead.setAttribute("cy", pt.y.toFixed(1));
      const activeBead = riderT > 0.01 ? Math.max(0.08, (0.82 - i * 0.12) * Math.min(1, riderT * 6)) : 0;
      bead.setAttribute("opacity", activeBead.toFixed(2));
    }

    if (slaBadgeRef.current) {
      const badgeAlpha = clamp01((p - 0.82) / 0.1);
      const badgeLift = (1 - badgeAlpha) * 10;
      slaBadgeRef.current.setAttribute("opacity", badgeAlpha.toFixed(2));
      slaBadgeRef.current.setAttribute("transform", `translate(0, ${badgeLift.toFixed(1)})`);
    }
  });

  const handleJumpChapter = useCallback((targetProgress: number) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const docTop = window.scrollY + rect.top;
    const scrollable = Math.max(1, el.offsetHeight - window.innerHeight);
    window.scrollTo({
      top: docTop + scrollable * clamp01(targetProgress),
      behavior: "smooth",
    });
  }, []);

  const radarPaths = useMemo(
    () =>
      HUBS.slice(1).map((h) => {
        const mx = safeN((DS1.x + h.x) / 2);
        const my = safeN((DS1.y + h.y) / 2 - 22);
        return {
          id: h.id,
          d: `M ${DS1.x} ${DS1.y} Q ${mx} ${my} ${h.x} ${h.y}`,
          tx: h.x,
          ty: h.y,
          score: h.score,
          isWinner: h.id === "ds-2",
        };
      }),
    []
  );

  const chapter = CHAPTERS[activeIdx] ?? CHAPTERS[0];

  return (
    <section
      ref={containerRef}
      aria-label="Rapid Flow failover recovery scroll story"
      className="relative h-[280vh] sm:h-[300vh] bg-gradient-to-b from-[#0f1a16] via-[#13201b] to-[#172520] text-[#faf9f4]"
    >
      <div className="sticky top-0 flex h-screen min-h-[580px] flex-col justify-center overflow-hidden">
        {/* Scroll-responsive ambient editorial glows */}
        <motion.div
          aria-hidden="true"
          className="pointer-events-none absolute -left-32 top-1/4 h-[520px] w-[520px] rounded-full"
          style={{
            background: "radial-gradient(circle, rgba(191,104,82,0.29) 0%, transparent 70%)",
            opacity: glowAlarmOpacity,
          }}
        />
        <motion.div
          aria-hidden="true"
          className="pointer-events-none absolute right-[-120px] top-[18%] h-[560px] w-[560px] rounded-full"
          style={{
            background: "radial-gradient(circle, rgba(67,151,132,0.27) 0%, transparent 70%)",
            opacity: glowTealOpacity,
          }}
        />
        <motion.div
          aria-hidden="true"
          className="pointer-events-none absolute bottom-[-160px] left-[30%] h-[480px] w-[620px] rounded-full"
          style={{
            background: "radial-gradient(circle, rgba(229,173,72,0.22) 0%, transparent 72%)",
            opacity: glowWarmOpacity,
          }}
        />

        {/* Subtle architectural dot-grid backdrop */}
        <motion.div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.14]"
          style={{
            y: bgParallaxY,
            backgroundImage: "radial-gradient(rgba(209,219,213,0.45) 1px, transparent 1px)",
            backgroundSize: "34px 34px",
          }}
        />

        {/* Main stage */}
        <div className="relative z-10 mx-auto grid w-full max-w-[1320px] grid-cols-1 items-center gap-6 px-5 sm:px-8 lg:grid-cols-[minmax(0,0.92fr)_minmax(0,1.08fr)] lg:gap-12">
          {/* LEFT COLUMN: kinetic numeral + spine + morphing chapter copy */}
          <div className="relative flex gap-4 sm:gap-7">
            {/* Vertical scroll-progress spine with clickable chapter dots */}
            <div className="relative flex flex-col items-center py-2" aria-label="Story chapter navigation">
              <div className="relative h-full min-h-[240px] w-[2px] overflow-hidden rounded-full bg-[#c9ddd2]/15">
                <motion.div
                  className="absolute inset-x-0 top-0 h-full origin-top rounded-full"
                  style={{
                    scaleY: spineScaleY,
                    background: "linear-gradient(180deg, #bf6852 0%, #e5ad48 32%, #439784 62%, #f5c869 100%)",
                  }}
                />
              </div>

              <div className="pointer-events-auto absolute inset-y-0 flex flex-col items-center justify-between py-1">
                {CHAPTER_LABELS_FOR_JUMP.map(({ idx, targetProgress, title }) => {
                  const ch = CHAPTERS[idx];
                  const active = idx === activeIdx;
                  const passed = idx < activeIdx;
                  return (
                    <button
                      key={ch.num}
                      type="button"
                      onClick={() => handleJumpChapter(targetProgress)}
                      aria-label={title}
                      aria-current={active ? "step" : undefined}
                      className="group relative flex h-6 w-6 cursor-pointer items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f5c869]"
                    >
                      <span
                        className="block rounded-full transition-all duration-300"
                        style={{
                          width: active ? "11px" : passed ? "7px" : "6px",
                          height: active ? "11px" : passed ? "7px" : "6px",
                          background: active || passed ? ch.accentHex : "rgba(209,219,213,0.34)",
                          boxShadow: active ? `0 0 0 5px ${ch.accentSoft}, 0 0 18px ${ch.accentHex}` : "none",
                        }}
                      />
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Chapter editorial content — zero-blank stacked crossfade driven cleanly by activeIdx */}
            <div className="relative min-w-0 flex-1 py-2">
              {/* Giant translucent kinetic numeral watermark */}
              <div className="pointer-events-none grid h-14 overflow-hidden sm:h-20 lg:h-24" aria-hidden="true">
                {CHAPTERS.map((ch, idx) => {
                  const isActive = idx === activeIdx;
                  return (
                    <motion.span
                      key={`num-${ch.num}`}
                      initial={false}
                      animate={{
                        opacity: isActive ? 0.48 : 0,
                        y: isActive ? 0 : idx < activeIdx ? -24 : 24,
                      }}
                      transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
                      className="col-start-1 row-start-1 block font-[family-name:var(--font-display)] text-6xl font-bold leading-none tracking-[-0.06em] tabular-nums sm:text-8xl lg:text-[108px]"
                      style={{
                        color: "transparent",
                        WebkitTextStroke: `1.5px ${ch.accentHex}`,
                      }}
                    >
                      {ch.num}
                    </motion.span>
                  );
                })}
              </div>

              {/* Crisp eyebrow pill */}
              <div className="mt-1 grid sm:mt-2">
                {CHAPTERS.map((ch, idx) => {
                  const isActive = idx === activeIdx;
                  const Icon = ch.Icon;
                  return (
                    <motion.div
                      key={`pill-${ch.num}`}
                      initial={false}
                      animate={{
                        opacity: isActive ? 1 : 0,
                        y: isActive ? 0 : idx < activeIdx ? -8 : 8,
                      }}
                      transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                      aria-hidden={!isActive}
                      className={`col-start-1 row-start-1 inline-flex w-fit items-center gap-2 rounded-full border px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.14em] tabular-nums ${
                        isActive ? "pointer-events-auto" : "pointer-events-none"
                      }`}
                      style={{
                        borderColor: `${ch.accentHex}55`,
                        background: ch.accentSoft,
                        color: ch.accentHex,
                      }}
                    >
                      <Icon size={12} aria-hidden="true" />
                      <span>
                        {ch.num} / 05 · {ch.label}
                      </span>
                    </motion.div>
                  );
                })}
              </div>

              {/* Morphing Headline + Copy (stacked grid — never goes blank mid-scroll!) */}
              <div className="mt-4 grid min-h-[146px] sm:min-h-[168px]">
                {CHAPTERS.map((ch, idx) => {
                  const isActive = idx === activeIdx;
                  return (
                    <motion.div
                      key={`copy-${ch.num}`}
                      initial={false}
                      animate={{
                        opacity: isActive ? 1 : 0,
                        y: isActive ? 0 : idx < activeIdx ? -18 : 18,
                      }}
                      transition={{ duration: 0.26, ease: [0.22, 1, 0.36, 1] }}
                      aria-hidden={!isActive}
                      className={`col-start-1 row-start-1 ${
                        isActive ? "pointer-events-auto" : "pointer-events-none"
                      }`}
                    >
                      <h2 className="font-[family-name:var(--font-display)] text-3xl font-semibold leading-[1.06] tracking-[-0.038em] text-[#faf9f4] sm:text-5xl lg:text-[54px]">
                        {ch.title}
                      </h2>
                      <p className="mt-3 max-w-md text-sm leading-relaxed text-[#d1dbd5]/90 sm:mt-4 sm:text-base lg:text-[17px]">
                        {ch.copy}
                      </p>
                    </motion.div>
                  );
                })}
              </div>

              {/* Live telemetry readout chip */}
              <div className="mt-4 grid">
                {CHAPTERS.map((ch, idx) => {
                  const isActive = idx === activeIdx;
                  return (
                    <motion.div
                      key={`metric-${ch.num}`}
                      initial={false}
                      animate={{
                        opacity: isActive ? 1 : 0,
                        y: isActive ? 0 : idx < activeIdx ? -8 : 8,
                      }}
                      transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                      aria-hidden={!isActive}
                      className={`col-start-1 row-start-1 inline-flex w-fit items-center gap-3 rounded-xl border border-[#c9ddd2]/16 bg-[#0f1a16]/78 px-4 py-2.5 backdrop-blur-md ${
                        isActive ? "pointer-events-auto" : "pointer-events-none"
                      }`}
                    >
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{
                          background: ch.accentHex,
                          boxShadow: `0 0 12px ${ch.accentHex}`,
                        }}
                        aria-hidden="true"
                      />
                      <span className="text-[11px] uppercase tracking-[0.12em] text-[#d1dbd5]/65">
                        {ch.metricLabel}
                      </span>
                      <span
                        className="font-mono text-xs font-semibold tabular-nums sm:text-[13px]"
                        style={{ color: ch.accentHex }}
                      >
                        {ch.metricValue}
                      </span>
                    </motion.div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* RIGHT COLUMN: Live Animated SVG Urban Network Schematic */}
          <div className="relative">
            <div className="relative overflow-hidden rounded-[26px] border border-[#c9ddd2]/15 bg-[#111e19]/82 p-4 shadow-[0_32px_90px_-30px_rgba(0,0,0,0.72)] backdrop-blur-xl sm:p-5">
              {/* Schematic top status bar */}
              <div className="mb-3 flex items-center justify-between border-b border-[#c9ddd2]/10 pb-2.5 text-[11px] uppercase tracking-[0.14em] text-[#c9ddd2]/68">
                <span className="inline-flex items-center gap-2 font-semibold">
                  <span
                    className="h-1.5 w-1.5 rounded-full transition-colors duration-300"
                    style={{ background: chapter.accentHex }}
                    aria-hidden="true"
                  />
                  SE Bengaluru · Failover Topology
                </span>
                <span className="font-mono font-semibold tabular-nums text-[#faf9f4]/90">
                  TRACE <span ref={pctTextRef}>0%</span>
                </span>
              </div>

              <svg
                viewBox="0 0 640 450"
                className="block h-auto max-h-[44vh] w-full sm:max-h-[54vh] lg:max-h-[62vh]"
                role="img"
                aria-label="Animated urban delivery network failover schematic"
              >
                <defs>
                  <linearGradient id="ssRescueGrad" x1="0" y1="1" x2="1" y2="0">
                    <stop offset="0%" stopColor="#e5ad48" />
                    <stop offset="48%" stopColor="#439784" />
                    <stop offset="100%" stopColor="#f5c869" />
                  </linearGradient>
                  <filter id="ssGlowSoft" x="-30%" y="-30%" width="160%" height="160%">
                    <feGaussianBlur stdDeviation="5" result="blur" />
                    <feMerge>
                      <feMergeNode in="blur" />
                      <feMergeNode in="SourceGraphic" />
                    </feMerge>
                  </filter>
                </defs>

                {/* Perspective arterial street grid */}
                <g stroke="#c9ddd2" strokeOpacity="0.08" strokeWidth="1">
                  {[80, 160, 240, 320, 400, 480, 560].map((gx) => (
                    <line key={`vx-${gx}`} x1={gx} y1="26" x2={gx} y2="424" />
                  ))}
                  {[70, 140, 210, 280, 350, 410].map((gy) => (
                    <line key={`hy-${gy}`} x1="28" y1={gy} x2="612" y2={gy} />
                  ))}
                </g>

                {/* Bellandur lake organic contour */}
                <path
                  d="M 432 238 C 468 206, 540 212, 558 258 C 570 292, 524 316, 476 298 C 438 284, 410 258, 432 238 Z"
                  fill="#477d85"
                  fillOpacity="0.16"
                  stroke="#477d85"
                  strokeOpacity="0.32"
                  strokeWidth="1.2"
                />
                <text x="494" y="264" textAnchor="middle" fill="#c9ddd2" fillOpacity="0.34" fontSize="9.5" letterSpacing="1.6">
                  BELLANDUR LAKE
                </text>

                {/* City block silhouettes */}
                {CITY_BLOCKS.map((b, i) => (
                  <rect
                    key={i}
                    x={b.x}
                    y={b.y}
                    width={b.w}
                    height={b.h}
                    rx="6"
                    fill="#c9ddd2"
                    fillOpacity={b.op}
                    stroke="#c9ddd2"
                    strokeOpacity={b.op * 1.4}
                    strokeWidth="0.75"
                  />
                ))}

                {/* Standby mesh network links */}
                {STANDBY_EDGES.map(([a, b], i) => (
                  <line
                    key={`edge-${i}`}
                    x1={HUBS[a].x}
                    y1={HUBS[a].y}
                    x2={HUBS[b].x}
                    y2={HUBS[b].y}
                    stroke="#c9ddd2"
                    strokeOpacity="0.11"
                    strokeWidth="1.2"
                    strokeDasharray="4 6"
                  />
                ))}

                {/* Interrupted primary path (DS-1 -> Customer) */}
                <motion.path
                  d={PRIMARY_PATH}
                  fill="none"
                  stroke="#bf6852"
                  strokeWidth="2.4"
                  strokeDasharray="7 8"
                  strokeLinecap="round"
                  style={{ opacity: primaryBlockedOpacity }}
                />

                {/* Phase 0.0-0.2: DS-1 terracotta repeating shockwaves */}
                {storyVisible && activeIdx === 0 && (
                  <motion.g style={{ opacity: shockOpacity }}>
                    <motion.circle
                      cx={DS1.x}
                      cy={DS1.y}
                      r="18"
                      fill="none"
                      stroke="#bf6852"
                      strokeWidth="2.2"
                      animate={{ r: [16, 62], opacity: [0.85, 0] }}
                      transition={{ duration: 2.0, repeat: Infinity, ease: "easeOut" }}
                    />
                    <motion.circle
                      cx={DS1.x}
                      cy={DS1.y}
                      r="18"
                      fill="none"
                      stroke="#bf6852"
                      strokeWidth="1.6"
                      animate={{ r: [16, 62], opacity: [0.65, 0] }}
                      transition={{ duration: 2.0, delay: 1.0, repeat: Infinity, ease: "easeOut" }}
                    />
                  </motion.g>
                )}

                {/* Phase 0.2-0.4: Scanning radar arcs sweeping DS-1 -> DS-2..DS-5 */}
                <motion.g style={{ opacity: radarOpacity }}>
                  {radarPaths.map((rp) => (
                    <g key={rp.id}>
                      <motion.path
                        d={rp.d}
                        fill="none"
                        stroke={rp.isWinner ? "#f5c869" : "#477d85"}
                        strokeWidth={rp.isWinner ? 2.6 : 1.4}
                        strokeDasharray={rp.isWinner ? undefined : "4 5"}
                        style={{ pathLength: radarPath }}
                        strokeLinecap="round"
                      />
                      <text
                        x={rp.tx + 18}
                        y={rp.ty - 10}
                        fill={rp.isWinner ? "#f5c869" : "#c9ddd2"}
                        fillOpacity={rp.isWinner ? 1 : 0.65}
                        fontSize="10"
                        fontFamily="monospace"
                        fontWeight={rp.isWinner ? "700" : "500"}
                      >
                        {rp.score}
                      </text>
                    </g>
                  ))}
                </motion.g>

                {/* DS-2 Marigold lock reticle */}
                <motion.g
                  style={{
                    opacity: ds2LockOpacity,
                    scale: ds2LockScale,
                    transformOrigin: `${DS2.x}px ${DS2.y}px`,
                  }}
                >
                  <circle
                    cx={DS2.x}
                    cy={DS2.y}
                    r="28"
                    fill="#e5ad48"
                    fillOpacity="0.1"
                    stroke="#f5c869"
                    strokeWidth="1.8"
                    strokeDasharray="10 8"
                  />
                  <rect
                    x={DS2.x - 24}
                    y={DS2.y - 24}
                    width="48"
                    height="48"
                    rx="12"
                    fill="none"
                    stroke="#f5c869"
                    strokeOpacity="0.5"
                    strokeWidth="1"
                  />
                </motion.g>

                {/* Phase 0.4-0.6: Glowing emerald failover Bezier path drawing itself */}
                <motion.path
                  d={RELAY_PATH}
                  fill="none"
                  stroke="#e5ad48"
                  strokeWidth="7"
                  strokeLinecap="round"
                  filter="url(#ssGlowSoft)"
                  style={{ pathLength: relayDraw, opacity: failoverGlowOp }}
                />
                <motion.path
                  d={RELAY_PATH}
                  fill="none"
                  stroke="#f5c869"
                  strokeWidth="3.2"
                  strokeLinecap="round"
                  style={{ pathLength: relayDraw }}
                />

                <motion.path
                  d={RESCUE_PATH}
                  fill="none"
                  stroke="#439784"
                  strokeWidth="8.5"
                  strokeLinecap="round"
                  filter="url(#ssGlowSoft)"
                  style={{ pathLength: rescueDraw, opacity: failoverGlowOp }}
                />
                <motion.path
                  d={RESCUE_PATH}
                  fill="none"
                  stroke="url(#ssRescueGrad)"
                  strokeWidth="3.8"
                  strokeLinecap="round"
                  style={{ pathLength: rescueDraw }}
                />

                {/* O(1) SKU Swap waypoint chip */}
                <motion.g style={{ opacity: swapBadgeOp }}>
                  <rect
                    x="156"
                    y="292"
                    width="88"
                    height="24"
                    rx="12"
                    fill="#192c26"
                    stroke="#439784"
                    strokeWidth="1.2"
                  />
                  <text
                    x="200"
                    y="308"
                    textAnchor="middle"
                    fill="#c9ddd2"
                    fontSize="10"
                    fontFamily="monospace"
                    fontWeight="700"
                  >
                    O(1) SWAP
                  </text>
                </motion.g>

                {/* SKU=0 badge beside DS-1 during stockout */}
                <motion.g style={{ opacity: skuTagOpacity }}>
                  <rect
                    x={DS1.x - 42}
                    y={DS1.y - 52}
                    width="84"
                    height="22"
                    rx="11"
                    fill="#321d17"
                    stroke="#bf6852"
                    strokeWidth="1.2"
                  />
                  <text
                    x={DS1.x}
                    y={DS1.y - 37}
                    textAnchor="middle"
                    fill="#f6c7b9"
                    fontSize="10"
                    fontFamily="monospace"
                    fontWeight="700"
                  >
                    QTY 0 ALERT
                  </text>
                </motion.g>

                {/* Phase 0.6-0.8: EV Rider Pod + 6-bead comet trail (DOM ref animated for 60fps) */}
                <motion.g style={{ opacity: riderVisibleOp }}>
                  {[0, 1, 2, 3, 4, 5].map((i) => (
                    <circle
                      key={`trail-${i}`}
                      ref={(el) => {
                        trailRefs.current[i] = el;
                      }}
                      cx={DS2.x}
                      cy={DS2.y}
                      r={Math.max(2.2, 6.2 - i * 0.72)}
                      fill={i < 2 ? "#f5c869" : "#439784"}
                      opacity="0"
                    />
                  ))}
                  <g ref={podGroupRef} transform={`translate(${DS2.x}, ${DS2.y})`}>
                    <circle cx="0" cy="0" r="16" fill="#439784" fillOpacity="0.28" />
                    <rect
                      x="-13"
                      y="-7"
                      width="26"
                      height="14"
                      rx="7"
                      fill="#f5c869"
                      stroke="#0f1a16"
                      strokeWidth="2.2"
                    />
                    <circle cx="6" cy="0" r="2.6" fill="#0f1a16" />
                    <rect x="-8" y="-3" width="8" height="6" rx="1.5" fill="#192c26" />
                  </g>
                </motion.g>

                {/* Hub nodes DS-1 .. DS-5 */}
                {HUBS.map((h) => {
                  const isDs1 = h.id === "ds-1";
                  const isDs2 = h.id === "ds-2";
                  const nodeFill = isDs1
                    ? "#bf6852"
                    : isDs2 && activeIdx >= 1
                      ? "#f5c869"
                      : "#439784";
                  return (
                    <g key={h.id}>
                      <circle cx={h.x} cy={h.y} r="18" fill={nodeFill} fillOpacity="0.16" />
                      <circle
                        cx={h.x}
                        cy={h.y}
                        r={isDs1 || isDs2 ? 10 : 7.5}
                        fill={nodeFill}
                        stroke="#0f1a16"
                        strokeWidth="3"
                      />
                      <text
                        x={h.x}
                        y={h.y + 28}
                        textAnchor="middle"
                        fill="#faf9f4"
                        fontSize="11.5"
                        fontWeight="700"
                        letterSpacing="0.04em"
                      >
                        {h.code}
                      </text>
                      <text
                        x={h.x}
                        y={h.y + 42}
                        textAnchor="middle"
                        fill="#c9ddd2"
                        fillOpacity="0.58"
                        fontSize="9.5"
                      >
                        {h.name}
                      </text>
                    </g>
                  );
                })}

                {/* Customer Doorstep + Phase 0.8-1.0 celebratory check-burst */}
                <g>
                  <motion.g
                    style={{
                      opacity: burstOpacity,
                      scale: burstScale,
                      transformOrigin: `${CUSTOMER.x}px ${CUSTOMER.y}px`,
                    }}
                  >
                    <circle
                      cx={CUSTOMER.x}
                      cy={CUSTOMER.y}
                      r="46"
                      fill="#718f70"
                      fillOpacity="0.12"
                      stroke="#718f70"
                      strokeOpacity="0.5"
                      strokeWidth="1.4"
                    />
                    <circle
                      cx={CUSTOMER.x}
                      cy={CUSTOMER.y}
                      r="30"
                      fill="#f5c869"
                      fillOpacity="0.18"
                      stroke="#f5c869"
                      strokeWidth="2"
                    />
                  </motion.g>

                  <circle
                    cx={CUSTOMER.x}
                    cy={CUSTOMER.y}
                    r="15"
                    fill="#192c26"
                    stroke={activeIdx >= 4 ? "#f5c869" : "#c9ddd2"}
                    strokeWidth="2.8"
                  />
                  {activeIdx >= 4 ? (
                    <motion.path
                      d={`M ${CUSTOMER.x - 5.5} ${CUSTOMER.y + 0.5} L ${CUSTOMER.x - 1.5} ${CUSTOMER.y + 4.5} L ${CUSTOMER.x + 6} ${CUSTOMER.y - 4.5}`}
                      fill="none"
                      stroke="#f5c869"
                      strokeWidth="2.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      style={{ pathLength: checkDraw }}
                    />
                  ) : (
                    <circle cx={CUSTOMER.x} cy={CUSTOMER.y} r="4" fill="#c9ddd2" />
                  )}

                  <text
                    x={CUSTOMER.x}
                    y={CUSTOMER.y + 34}
                    textAnchor="middle"
                    fill="#faf9f4"
                    fontSize="11"
                    fontWeight="700"
                    letterSpacing="0.04em"
                  >
                    CUSTOMER
                  </text>

                  {/* Final SLA SAFE badge */}
                  <g ref={slaBadgeRef} opacity="0">
                    <rect
                      x={CUSTOMER.x - 134}
                      y={CUSTOMER.y - 72}
                      width="216"
                      height="30"
                      rx="15"
                      fill="#192c26"
                      stroke="#f5c869"
                      strokeOpacity="0.72"
                      strokeWidth="1.2"
                    />
                    <text
                      x={CUSTOMER.x - 26}
                      y={CUSTOMER.y - 53}
                      textAnchor="middle"
                      fill="#f5c869"
                      fontSize="10"
                      fontFamily="monospace"
                      fontWeight="700"
                    >
                      ETA 4.2m · 80% CI [3.8–4.9m] · SLA SAFE
                    </text>
                  </g>
                </g>
              </svg>

              {/* Corner crosshairs for editorial precision */}
              <div className="mt-2 flex items-center justify-between text-[10.5px] text-[#c9ddd2]/55">
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 size={12} className="text-[#718f70]" aria-hidden="true" />
                  Deterministic failover · Zero order cancellation
                </span>
                <span className="hidden font-mono sm:inline">12.93° N, 77.62° E</span>
              </div>
            </div>
          </div>
        </div>

        {/* Subtle bottom scroll cue */}
        <motion.div
          style={{ opacity: hintOpacity }}
          aria-hidden="true"
          className="pointer-events-none absolute bottom-5 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full border border-[#c9ddd2]/15 bg-[#0f1a16]/65 px-3.5 py-1.5 text-[11px] font-medium uppercase tracking-[0.14em] text-[#c9ddd2]/78 backdrop-blur-md"
        >
          <span>Scroll to trace recovery</span>
          <ArrowDown size={12} className="animate-bounce text-[#e5ad48]" />
        </motion.div>
      </div>
    </section>
  );
}
