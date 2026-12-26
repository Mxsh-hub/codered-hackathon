"use client";

/**
 * Rapid Flow kinetic motion primitives & designer-grade visual effects.
 * Preserves the daylight editorial palette (Deep Forest, Warm Paper, Mineral Sage,
 * Marigold, Monsoon Teal, Terracotta) with zero per-frame React re-renders and full
 * prefers-reduced-motion compliance.
 */

import * as React from "react";
import {
  AnimatePresence,
  motion,
  useMotionValue,
  useReducedMotion,
  useSpring,
} from "framer-motion";

const KINETIC_EASE = [0.22, 1, 0.36, 1] as const;

const INTERACTIVE_SELECTOR =
  'a, button, [role="button"], input, select, textarea, summary, label[for]';

/* ---------------- KineticCursor ---------------- */

export function KineticCursor() {
  const reduced = Boolean(useReducedMotion());
  const [enabled, setEnabled] = React.useState(false);
  const [label, setLabel] = React.useState<string | null>(null);
  const [interactive, setInteractive] = React.useState(false);

  const rawX = useMotionValue(-120);
  const rawY = useMotionValue(-120);
  const visibility = useMotionValue(0);
  const pressScale = useMotionValue(1);

  const ringX = useSpring(rawX, { stiffness: 280, damping: 26, mass: 0.55 });
  const ringY = useSpring(rawY, { stiffness: 280, damping: 26, mass: 0.55 });
  const dotX = useSpring(rawX, { stiffness: 820, damping: 40, mass: 0.22 });
  const dotY = useSpring(rawY, { stiffness: 820, damping: 40, mass: 0.22 });
  const smoothScale = useSpring(pressScale, {
    stiffness: 520,
    damping: 32,
    mass: 0.4,
  });

  React.useEffect(() => {
    if (typeof window === "undefined" || reduced) {
      setEnabled(false);
      return;
    }

    const pointerMq = window.matchMedia("(pointer: fine)");
    const syncPointerSupport = () => setEnabled(pointerMq.matches);
    syncPointerSupport();

    pointerMq.addEventListener("change", syncPointerSupport);
    return () => {
      pointerMq.removeEventListener("change", syncPointerSupport);
    };
  }, [reduced]);

  React.useEffect(() => {
    if (!enabled) return;

    let currentLabel: string | null = null;
    let currentInteractive = false;

    const inspectTarget = (target: EventTarget | null) => {
      const el = target instanceof Element ? target : null;
      const cursorHost = el?.closest("[data-cursor]");
      const nextLabel = cursorHost?.getAttribute("data-cursor")?.trim() || null;
      const nextInteractive =
        nextLabel === null && Boolean(el?.closest(INTERACTIVE_SELECTOR));

      if (nextLabel !== currentLabel) {
        currentLabel = nextLabel;
        setLabel(nextLabel);
      }
      if (nextInteractive !== currentInteractive) {
        currentInteractive = nextInteractive;
        setInteractive(nextInteractive);
      }
    };

    const handleMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" && e.pointerType !== "pen") return;
      rawX.set(e.clientX);
      rawY.set(e.clientY);
      if (visibility.get() < 1) {
        visibility.set(1);
      }
      inspectTarget(e.target);
    };

    const handleOver = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" && e.pointerType !== "pen") return;
      inspectTarget(e.target);
    };

    const handleDown = () => pressScale.set(0.84);
    const handleUp = () => pressScale.set(1);

    const handleLeave = () => {
      visibility.set(0);
      if (currentLabel !== null) {
        currentLabel = null;
        setLabel(null);
      }
      if (currentInteractive) {
        currentInteractive = false;
        setInteractive(false);
      }
    };

    window.addEventListener("pointermove", handleMove, { passive: true });
    window.addEventListener("pointerover", handleOver, { passive: true });
    window.addEventListener("pointerdown", handleDown, { passive: true });
    window.addEventListener("pointerup", handleUp, { passive: true });
    document.documentElement.addEventListener("pointerleave", handleLeave);
    window.addEventListener("blur", handleLeave);

    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerover", handleOver);
      window.removeEventListener("pointerdown", handleDown);
      window.removeEventListener("pointerup", handleUp);
      document.documentElement.removeEventListener("pointerleave", handleLeave);
      window.removeEventListener("blur", handleLeave);
    };
  }, [enabled, pressScale, rawX, rawY, visibility]);

  if (!enabled || reduced) {
    return null;
  }

  const hasLabel = Boolean(label);

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-[999] overflow-hidden"
    >
      {/* Trailing magnetic ring / contextual editorial label pill */}
      <motion.div
        className="pointer-events-none fixed left-0 top-0 will-change-transform"
        style={{
          x: ringX,
          y: ringY,
          opacity: visibility,
        }}
      >
        <motion.div
          className="-translate-x-1/2 -translate-y-1/2"
          style={{ scale: smoothScale }}
        >
          <motion.div
            animate={
              hasLabel
                ? {
                    height: 30,
                    minWidth: 74,
                    paddingLeft: 14,
                    paddingRight: 14,
                    borderRadius: 9999,
                    backgroundColor: "rgba(25, 44, 38, 0.94)",
                    borderColor: "rgba(229, 173, 72, 0.58)",
                    boxShadow:
                      "0 10px 26px -10px rgba(14, 23, 20, 0.45), 0 0 0 1px rgba(250, 249, 244, 0.16) inset",
                  }
                : interactive
                  ? {
                      height: 44,
                      minWidth: 44,
                      paddingLeft: 0,
                      paddingRight: 0,
                      borderRadius: 9999,
                      backgroundColor: "rgba(229, 173, 72, 0.15)",
                      borderColor: "rgba(204, 148, 48, 0.8)",
                      boxShadow: "0 0 0 1px rgba(250, 249, 244, 0.42)",
                    }
                  : {
                      height: 28,
                      minWidth: 28,
                      paddingLeft: 0,
                      paddingRight: 0,
                      borderRadius: 9999,
                      backgroundColor: "rgba(250, 249, 244, 0.08)",
                      borderColor: "rgba(25, 44, 38, 0.42)",
                      boxShadow: "0 0 0 1px rgba(250, 249, 244, 0.55)",
                    }
            }
            transition={{
              type: "spring",
              stiffness: 390,
              damping: 30,
              mass: 0.6,
            }}
            className="flex items-center justify-center border backdrop-blur-[2px]"
          >
            <AnimatePresence mode="wait" initial={false}>
              {label ? (
                <motion.span
                  key={label}
                  initial={{ opacity: 0, y: 4, scale: 0.92 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -4, scale: 0.92 }}
                  transition={{ duration: 0.16, ease: KINETIC_EASE }}
                  className="whitespace-nowrap font-display text-[10px] font-semibold tracking-[0.16em] text-[#faf9f4] uppercase"
                >
                  {label}
                </motion.span>
              ) : null}
            </AnimatePresence>
          </motion.div>
        </motion.div>
      </motion.div>

      {/* Precision marigold tip dot */}
      <motion.div
        className="pointer-events-none fixed left-0 top-0 will-change-transform"
        style={{
          x: dotX,
          y: dotY,
          opacity: visibility,
        }}
      >
        <motion.div
          animate={{
            scale: hasLabel ? 0 : interactive ? 0.6 : 1,
            opacity: hasLabel ? 0 : 1,
          }}
          transition={{ duration: 0.16, ease: KINETIC_EASE }}
          className="h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#e5ad48] shadow-[0_0_0_1px_rgba(25,44,38,0.32)]"
        />
      </motion.div>
    </div>
  );
}

/* ---------------- MagneticButton ---------------- */

export function MagneticButton({
  children,
  className = "",
  strength = 0.28,
}: {
  children: React.ReactNode;
  className?: string;
  strength?: number;
}) {
  const reduced = Boolean(useReducedMotion());
  const x = useMotionValue(0);
  const y = useMotionValue(0);

  const springX = useSpring(x, { stiffness: 380, damping: 22, mass: 0.45 });
  const springY = useSpring(y, { stiffness: 380, damping: 22, mass: 0.45 });

  const handleMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (reduced || e.pointerType === "touch") return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dx = e.clientX - (rect.left + rect.width / 2);
    const dy = e.clientY - (rect.top + rect.height / 2);
    x.set(dx * strength);
    y.set(dy * strength);
  };

  const handleReset = () => {
    x.set(0);
    y.set(0);
  };

  return (
    <motion.div
      className={`inline-flex will-change-transform ${className}`}
      onPointerMove={handleMove}
      onPointerLeave={handleReset}
      onBlur={handleReset}
      whileTap={reduced ? undefined : { scale: 0.975 }}
      style={{
        x: reduced ? 0 : springX,
        y: reduced ? 0 : springY,
      }}
    >
      {children}
    </motion.div>
  );
}

/* ---------------- SpotlightCard ---------------- */

export function SpotlightCard({
  children,
  className = "",
  spotlightColor = "rgba(229,173,72,0.18)",
  borderGlow = "rgba(229,173,72,0.5)",
  tiltDeg = 5,
}: {
  children: React.ReactNode;
  className?: string;
  spotlightColor?: string;
  borderGlow?: string;
  tiltDeg?: number;
}) {
  const reduced = Boolean(useReducedMotion());
  const cardRef = React.useRef<HTMLDivElement | null>(null);

  const rx = useMotionValue(0);
  const ry = useMotionValue(0);

  const springRx = useSpring(rx, { stiffness: 280, damping: 24, mass: 0.65 });
  const springRy = useSpring(ry, { stiffness: 280, damping: 24, mass: 0.65 });

  const handleMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (reduced || e.pointerType === "touch") return;
    const el = cardRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;

    // Direct CSS custom property mutation avoids React re-renders per pointer frame.
    el.style.setProperty("--mx", `${px}px`);
    el.style.setProperty("--my", `${py}px`);

    if (tiltDeg !== 0) {
      const nx = Math.max(0, Math.min(1, px / rect.width));
      const ny = Math.max(0, Math.min(1, py / rect.height));
      ry.set((nx - 0.5) * tiltDeg * 2);
      rx.set((0.5 - ny) * tiltDeg * 2);
    }
  };

  const handleLeave = () => {
    rx.set(0);
    ry.set(0);
  };

  const cardStyle = {
    "--rf-spot-color": spotlightColor,
    "--rf-spot-border": borderGlow,
    transformPerspective: 980,
    rotateX: reduced || tiltDeg === 0 ? 0 : springRx,
    rotateY: reduced || tiltDeg === 0 ? 0 : springRy,
    transformStyle: reduced || tiltDeg === 0 ? undefined : "preserve-3d",
  } as React.CSSProperties;

  return (
    <motion.div
      ref={cardRef}
      onPointerMove={handleMove}
      onPointerLeave={handleLeave}
      style={cardStyle}
      className={`rf-spotlight-card will-change-transform ${className}`}
    >
      {children}
    </motion.div>
  );
}

/* ---------------- KineticTextReveal ---------------- */

const MOTION_TAGS = {
  h1: motion.h1,
  h2: motion.h2,
  h3: motion.h3,
  p: motion.p,
  span: motion.span,
} as const;

export function KineticTextReveal({
  text,
  className = "",
  delay = 0,
  as = "span",
}: {
  text: string;
  className?: string;
  delay?: number;
  as?: "h1" | "h2" | "h3" | "p" | "span";
}) {
  const reduced = Boolean(useReducedMotion());
  const words = React.useMemo(() => text.split(/\s+/).filter(Boolean), [text]);

  if (reduced || words.length === 0) {
    const PlainTag = as;
    return <PlainTag className={className}>{text}</PlainTag>;
  }

  const MotionTag = MOTION_TAGS[as];
  const stagger = words.length > 14 ? 0.025 : 0.045;

  const containerVariants = {
    hidden: {},
    visible: {
      transition: {
        staggerChildren: stagger,
        delayChildren: delay,
      },
    },
  };

  const wordVariants = {
    hidden: {
      y: "115%",
      rotate: 2.5,
      opacity: 0.001,
    },
    visible: {
      y: "0%",
      rotate: 0,
      opacity: 1,
      transition: {
        type: "spring" as const,
        stiffness: 260,
        damping: 28,
        mass: 0.85,
      },
    },
  };

  return (
    <MotionTag
      aria-label={text}
      className={className}
      variants={containerVariants}
      initial="hidden"
      {...(as === "h1"
        ? { animate: "visible" }
        : { whileInView: "visible", viewport: { once: true, amount: 0.2 } })}
    >
      {words.map((word, index) => (
        <React.Fragment key={`${word}-${index}`}>
          <span
            aria-hidden="true"
            className="inline-block overflow-hidden pb-[0.08em] -mb-[0.08em] align-bottom"
          >
            <motion.span
              variants={wordVariants}
              className="inline-block origin-bottom-left will-change-transform"
            >
              {word}
            </motion.span>
          </span>
          {index < words.length - 1 ? " " : null}
        </React.Fragment>
      ))}
    </MotionTag>
  );
}

/* ---------------- InfiniteMarquee ---------------- */

export function InfiniteMarquee({
  items,
  speedSec = 28,
  reverse = false,
  className = "",
}: {
  items: React.ReactNode[];
  speedSec?: number;
  reverse?: boolean;
  className?: string;
}) {
  const reduced = Boolean(useReducedMotion());

  if (!items.length) {
    return null;
  }

  if (reduced) {
    return (
      <div className={`flex flex-wrap items-center gap-3 ${className}`}>
        {items.map((item, idx) => (
          <div key={idx} className="shrink-0">
            {item}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div
      className={`rf-marquee-mask w-full overflow-hidden ${className}`}
      data-marquee-direction={reverse ? "reverse" : "forward"}
    >
      <div
        className="flex w-max items-center will-change-transform hover:[animation-play-state:paused] focus-within:[animation-play-state:paused]"
        style={{
          animation: `${reverse ? "rf-marquee-x-reverse" : "rf-marquee-x"} ${Math.max(4, speedSec)}s linear infinite`,
        }}
      >
        {[0, 1].map((copyIndex) => (
          <div
            key={copyIndex}
            aria-hidden={copyIndex === 1 ? true : undefined}
            className="flex shrink-0 items-center gap-5 pr-5"
          >
            {items.map((item, itemIndex) => (
              <div key={`${copyIndex}-${itemIndex}`} className="shrink-0">
                {item}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------------- AmbientMeshBackdrop ---------------- */

export function AmbientMeshBackdrop({
  variant = "light",
  className = "",
}: {
  variant?: "light" | "forest";
  className?: string;
}) {
  const isForest = variant === "forest";

  const orb1 = isForest
    ? "radial-gradient(circle, rgba(229, 173, 72, 0.16) 0%, rgba(229, 173, 72, 0.04) 42%, transparent 72%)"
    : "radial-gradient(circle, rgba(229, 173, 72, 0.2) 0%, rgba(229, 173, 72, 0.05) 45%, transparent 72%)";

  const orb2 = isForest
    ? "radial-gradient(circle, rgba(67, 151, 132, 0.24) 0%, rgba(71, 125, 133, 0.07) 44%, transparent 72%)"
    : "radial-gradient(circle, rgba(67, 151, 132, 0.17) 0%, rgba(71, 125, 133, 0.05) 46%, transparent 72%)";

  const orb3 = isForest
    ? "radial-gradient(circle, rgba(201, 221, 210, 0.13) 0%, rgba(113, 143, 112, 0.04) 45%, transparent 72%)"
    : "radial-gradient(circle, rgba(169, 198, 182, 0.28) 0%, rgba(201, 221, 210, 0.08) 46%, transparent 72%)";

  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none absolute inset-0 overflow-hidden ${className}`}
    >
      <div
        className="rf-aurora-1 absolute -top-[22%] -right-[10%] h-[58%] w-[56%] rounded-full"
        style={{ background: orb1 }}
      />
      <div
        className="rf-aurora-2 absolute -bottom-[24%] -left-[12%] h-[62%] w-[58%] rounded-full"
        style={{ background: orb2 }}
      />
      <div
        className="rf-aurora-3 absolute left-[24%] top-[14%] h-[52%] w-[48%] rounded-full"
        style={{ background: orb3 }}
      />
    </div>
  );
}

/* ---------------- HeaderHeartbeat ---------------- */

const HEARTBEAT_PALETTE = {
  marigold: {
    rail: "rgba(229, 173, 72, 0.16)",
    core: "#e5ad48",
    peak: "#f7d58b",
  },
  teal: {
    rail: "rgba(67, 151, 132, 0.18)",
    core: "#439784",
    peak: "#8ad4c3",
  },
  alarm: {
    rail: "rgba(191, 104, 82, 0.18)",
    core: "#bf6852",
    peak: "#e49986",
  },
} as const;

export function HeaderHeartbeat({
  active = true,
  tone = "marigold",
  className = "",
}: {
  active?: boolean;
  tone?: "marigold" | "teal" | "alarm";
  className?: string;
}) {
  const reduced = Boolean(useReducedMotion());
  const rawId = React.useId();
  const gradientId = `rf-hb-${rawId.replace(/:/g, "")}`;
  const palette = HEARTBEAT_PALETTE[tone];
  const shouldAnimate = active && !reduced;

  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none absolute inset-x-0 bottom-0 h-[3px] overflow-hidden ${className}`}
    >
      <svg
        viewBox="0 0 1200 6"
        preserveAspectRatio="none"
        className="block h-full w-full"
      >
        <defs>
          <linearGradient
            id={gradientId}
            gradientUnits="userSpaceOnUse"
            x1="0"
            y1="0"
            x2="1200"
            y2="0"
          >
            <stop offset="0%" stopColor={palette.core} stopOpacity="0.35" />
            <stop offset="50%" stopColor={palette.peak} stopOpacity="1" />
            <stop offset="100%" stopColor={palette.core} stopOpacity="0.35" />
          </linearGradient>
        </defs>

        {/* Base editorial rail */}
        <path
          d="M0 3.2 L1200 3.2"
          fill="none"
          stroke={palette.rail}
          strokeWidth="1.5"
        />

        {shouldAnimate ? (
          <>
            {/* Trailing soft telemetry echo */}
            <path
              d="M0 3.2 L510 3.2 L526 3.2 L534 1.1 L543 5.1 L552 3.2 L568 3.2 L1200 3.2"
              fill="none"
              stroke={palette.core}
              strokeOpacity="0.4"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              pathLength={100}
              strokeDasharray="24 76"
              className="rf-heartbeat-dash"
            />
            {/* Crisp leading telemetry pulse */}
            <path
              d="M0 3.2 L510 3.2 L526 3.2 L534 1.1 L543 5.1 L552 3.2 L568 3.2 L1200 3.2"
              fill="none"
              stroke={`url(#${gradientId})`}
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              pathLength={100}
              strokeDasharray="13 87"
              className="rf-heartbeat-dash"
            />
          </>
        ) : (
          <path
            d="M0 3.2 L1200 3.2"
            fill="none"
            stroke={palette.core}
            strokeOpacity="0.32"
            strokeWidth="1.5"
          />
        )}
      </svg>
    </div>
  );
}
