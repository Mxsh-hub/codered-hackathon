"use client";

/**
 * Rapid Flow motion primitives built on Framer Motion.
 * Tuned to the editorial Forest / Ivory / Sage / Marigold / Teal / Terracotta system
 * with strict prefers-reduced-motion compliance and zero per-frame React re-renders.
 */

import * as React from "react";
import {
  motion,
  useMotionTemplate,
  useMotionValue,
  useMotionValueEvent,
  useScroll,
  useSpring,
} from "framer-motion";
import { useReducedMotion } from "@/hooks/useReducedMotion";

export const RF_EASE = [0.22, 1, 0.36, 1] as const;

export const RF_SPRING = {
  type: "spring",
  stiffness: 320,
  damping: 30,
  mass: 0.9,
} as const;

export const RF_SPRING_SNAPPY = {
  type: "spring",
  stiffness: 460,
  damping: 34,
  mass: 0.7,
} as const;

/* ---------------- AnimatedNumber ---------------- */

export type FlashTone = "pulse" | "ok" | "alarm" | "rain" | "auto" | "none";

export interface AnimatedNumberProps {
  value: number;
  format?: (value: number) => string;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  locale?: string;
  className?: string;
  flashTone?: FlashTone;
  ariaLabel?: string;
}

const FLASH_COLOR_MAP: Record<Exclude<FlashTone, "auto" | "none">, string> = {
  pulse: "rgba(229, 173, 72, 0.28)",
  ok: "rgba(113, 143, 112, 0.26)",
  alarm: "rgba(191, 104, 82, 0.26)",
  rain: "rgba(71, 125, 133, 0.26)",
};

export function AnimatedNumber({
  value,
  format,
  decimals,
  prefix = "",
  suffix = "",
  locale = "en-IN",
  className = "",
  flashTone = "pulse",
  ariaLabel,
}: AnimatedNumberProps) {
  const reduced = Boolean(useReducedMotion());
  const formatRef = React.useRef<(v: number) => string>(() => "");

  const computeText = React.useCallback(
    (v: number) => {
      if (!Number.isFinite(v)) return `${prefix}--${suffix}`;
      if (format) return `${prefix}${format(v)}${suffix}`;
      if (decimals !== undefined) {
        return `${prefix}${v.toLocaleString(locale, {
          minimumFractionDigits: decimals,
          maximumFractionDigits: decimals,
        })}${suffix}`;
      }
      return `${prefix}${Math.round(v).toLocaleString(locale)}${suffix}`;
    },
    [decimals, format, locale, prefix, suffix],
  );

  formatRef.current = computeText;

  const rawValue = useMotionValue(value);
  const springValue = useSpring(rawValue, {
    stiffness: 190,
    damping: 28,
    mass: 0.85,
  });
  const display = useMotionValue<string>(computeText(value));

  useMotionValueEvent(springValue, "change", (latest) => {
    display.set(formatRef.current(latest));
  });

  const prevValueRef = React.useRef<number>(value);
  const flashTimerRef = React.useRef<number | null>(null);
  const [flashBg, setFlashBg] = React.useState<string>("transparent");

  React.useEffect(() => {
    const prev = prevValueRef.current;
    const changed = Number.isFinite(value) && value !== prev;
    prevValueRef.current = value;

    if (reduced) {
      rawValue.jump(value);
      springValue.jump(value);
      return;
    }

    rawValue.set(value);

    if (changed && flashTone !== "none") {
      const resolvedTone: Exclude<FlashTone, "auto" | "none"> =
        flashTone === "auto"
          ? value >= prev
            ? "ok"
            : "alarm"
          : flashTone;
      setFlashBg(FLASH_COLOR_MAP[resolvedTone]);
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
      flashTimerRef.current = window.setTimeout(() => {
        setFlashBg("transparent");
        flashTimerRef.current = null;
      }, 420);
    }
  }, [value, reduced, flashTone, rawValue, springValue]);

  React.useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
    };
  }, []);

  // Ensure formatting prop changes update rendered text immediately.
  React.useEffect(() => {
    const current = springValue.get();
    display.set(computeText(reduced ? value : current));
  }, [computeText, display, reduced, springValue, value]);

  return (
    <motion.span
      aria-label={ariaLabel}
      className={`inline-block rounded-[4px] tabular-nums transition-colors duration-500 ${className}`}
      style={{ backgroundColor: reduced ? "transparent" : flashBg }}
    >
      {display}
    </motion.span>
  );
}

/* ---------------- FadeRise ---------------- */

export interface FadeRiseProps {
  children: React.ReactNode;
  className?: string;
  delay?: number;
  duration?: number;
  y?: number;
  once?: boolean;
  mode?: "mount" | "viewport";
  amount?: "some" | "all" | number;
}

export function FadeRise({
  children,
  className,
  delay = 0,
  duration = 0.5,
  y = 14,
  once = true,
  mode = "viewport",
  amount = "some",
}: FadeRiseProps) {
  const reduced = Boolean(useReducedMotion());

  if (reduced) {
    return <div className={className}>{children}</div>;
  }

  const target = { opacity: 1, y: 0 };

  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y }}
      {...(mode === "mount"
        ? { animate: target }
        : { whileInView: target, viewport: { once, amount } })}
      transition={{ duration, delay, ease: RF_EASE }}
    >
      {children}
    </motion.div>
  );
}

/* ---------------- StaggerGroup & StaggerItem ---------------- */

export interface StaggerGroupProps {
  children: React.ReactNode;
  className?: string;
  stagger?: number;
  delayChildren?: number;
  mode?: "mount" | "viewport";
  once?: boolean;
  amount?: "some" | "all" | number;
}

export function StaggerGroup({
  children,
  className,
  stagger = 0.06,
  delayChildren = 0.04,
  mode = "viewport",
  once = true,
  amount = "some",
}: StaggerGroupProps) {
  const reduced = Boolean(useReducedMotion());

  if (reduced) {
    return <div className={className}>{children}</div>;
  }

  const variants = {
    hidden: {},
    visible: {
      transition: {
        staggerChildren: stagger,
        delayChildren,
      },
    },
  };

  return (
    <motion.div
      className={className}
      variants={variants}
      initial="hidden"
      {...(mode === "mount"
        ? { animate: "visible" }
        : { whileInView: "visible", viewport: { once, amount } })}
    >
      {children}
    </motion.div>
  );
}

export interface StaggerItemProps {
  children: React.ReactNode;
  className?: string;
  y?: number;
  duration?: number;
}

export function StaggerItem({
  children,
  className,
  y = 12,
  duration = 0.45,
}: StaggerItemProps) {
  const reduced = Boolean(useReducedMotion());

  if (reduced) {
    return <div className={className}>{children}</div>;
  }

  return (
    <motion.div
      className={className}
      variants={{
        hidden: { opacity: 0, y },
        visible: {
          opacity: 1,
          y: 0,
          transition: { duration, ease: RF_EASE },
        },
      }}
    >
      {children}
    </motion.div>
  );
}

/* ---------------- TiltCard ---------------- */

export interface TiltCardProps
  extends Omit<
    React.HTMLAttributes<HTMLDivElement>,
    "onAnimationStart" | "onDrag" | "onDragStart" | "onDragEnd"
  > {
  maxTilt?: number;
  glare?: boolean;
  glareColor?: string;
  perspective?: number;
}

export function TiltCard({
  children,
  className = "",
  maxTilt = 4.5,
  glare = true,
  glareColor = "rgba(250, 249, 244, 0.34)",
  perspective = 960,
  style,
  onPointerMove,
  onPointerEnter,
  onPointerLeave,
  ...rest
}: TiltCardProps) {
  const reduced = Boolean(useReducedMotion());
  const rx = useMotionValue(0);
  const ry = useMotionValue(0);
  const gx = useMotionValue(50);
  const gy = useMotionValue(50);
  const glareOpacity = useMotionValue(0);

  const springRx = useSpring(rx, { stiffness: 260, damping: 24, mass: 0.7 });
  const springRy = useSpring(ry, { stiffness: 260, damping: 24, mass: 0.7 });
  const springGx = useSpring(gx, { stiffness: 220, damping: 28 });
  const springGy = useSpring(gy, { stiffness: 220, damping: 28 });
  const springGlare = useSpring(glareOpacity, { stiffness: 240, damping: 26 });

  const sheenBackground = useMotionTemplate`radial-gradient(360px circle at ${springGx}% ${springGy}%, ${glareColor}, transparent 62%)`;

  const handleMove = (e: React.PointerEvent<HTMLDivElement>) => {
    onPointerMove?.(e);
    if (reduced || e.pointerType === "touch") return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const px = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const py = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    ry.set((px - 0.5) * maxTilt * 2);
    rx.set((0.5 - py) * maxTilt * 2);
    gx.set(px * 100);
    gy.set(py * 100);
  };

  const handleEnter = (e: React.PointerEvent<HTMLDivElement>) => {
    onPointerEnter?.(e);
    if (reduced || e.pointerType === "touch") return;
    glareOpacity.set(1);
  };

  const handleLeave = (e: React.PointerEvent<HTMLDivElement>) => {
    onPointerLeave?.(e);
    rx.set(0);
    ry.set(0);
    glareOpacity.set(0);
  };

  return (
    <motion.div
      {...rest}
      onPointerMove={handleMove}
      onPointerEnter={handleEnter}
      onPointerLeave={handleLeave}
      style={{
        ...style,
        transformPerspective: perspective,
        rotateX: reduced ? 0 : springRx,
        rotateY: reduced ? 0 : springRy,
        transformStyle: reduced ? undefined : "preserve-3d",
      }}
      className={`relative will-change-transform ${className}`}
    >
      {children}
      {glare && !reduced && (
        <motion.div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-[inherit]"
          style={{
            background: sheenBackground,
            opacity: springGlare,
          }}
        />
      )}
    </motion.div>
  );
}

/* ---------------- PulseBeacon ---------------- */

export type BeaconTone = "ok" | "pulse" | "alarm" | "rain" | "forest";
export type BeaconSize = "xs" | "sm" | "md" | "lg";

const BEACON_COLOR: Record<BeaconTone, string> = {
  ok: "var(--ok)",
  pulse: "var(--pulse)",
  alarm: "var(--alarm)",
  rain: "var(--rain)",
  forest: "var(--forest)",
};

const BEACON_SIZE: Record<BeaconSize, string> = {
  xs: "h-1.5 w-1.5",
  sm: "h-2 w-2",
  md: "h-2.5 w-2.5",
  lg: "h-3 w-3",
};

export interface PulseBeaconProps {
  tone?: BeaconTone;
  size?: BeaconSize;
  active?: boolean;
  className?: string;
  ariaLabel?: string;
}

export function PulseBeacon({
  tone = "ok",
  size = "sm",
  active = true,
  className = "",
  ariaLabel,
}: PulseBeaconProps) {
  const reduced = Boolean(useReducedMotion());
  const color = BEACON_COLOR[tone];

  return (
    <span
      role={ariaLabel ? "status" : undefined}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : true}
      className={`relative inline-flex shrink-0 items-center justify-center ${BEACON_SIZE[size]} ${className}`}
      style={{ color }}
    >
      {active && !reduced && (
        <motion.span
          className="pointer-events-none absolute inset-0 rounded-full"
          style={{ backgroundColor: color }}
          initial={{ scale: 0.9, opacity: 0.55 }}
          animate={{ scale: 2.35, opacity: 0 }}
          transition={{
            duration: 1.9,
            repeat: Infinity,
            ease: RF_EASE,
          }}
        />
      )}
      <span
        className="relative inline-block h-full w-full rounded-full"
        style={{ backgroundColor: color }}
      />
    </span>
  );
}

/* ---------------- ScrollProgressBar ---------------- */

export interface ScrollProgressBarProps {
  className?: string;
  color?: string;
  heightClass?: string;
}

export function ScrollProgressBar({
  className = "",
  color = "linear-gradient(90deg, var(--pulse-deep) 0%, var(--pulse) 65%, #f0c46c 100%)",
  heightClass = "h-[2.5px]",
}: ScrollProgressBarProps) {
  const reduced = Boolean(useReducedMotion());
  const { scrollYProgress } = useScroll();
  const smoothProgress = useSpring(scrollYProgress, {
    stiffness: 260,
    damping: 32,
    restDelta: 0.001,
  });

  return (
    <motion.div
      aria-hidden="true"
      className={`pointer-events-none fixed inset-x-0 top-0 z-50 origin-left ${heightClass} ${className}`}
      style={{
        scaleX: reduced ? scrollYProgress : smoothProgress,
        background: color,
      }}
    />
  );
}

/* ---------------- ShimmerBar ---------------- */

export type ShimmerTone = "forest" | "pulse" | "rain" | "ok" | "alarm";

const SHIMMER_FILL: Record<ShimmerTone, string> = {
  forest: "var(--forest)",
  pulse: "var(--pulse)",
  rain: "var(--rain)",
  ok: "var(--ok)",
  alarm: "var(--alarm)",
};

export interface ShimmerBarProps {
  value?: number;
  tone?: ShimmerTone;
  heightClass?: string;
  className?: string;
  trackClassName?: string;
  shimmer?: boolean;
  ariaLabel?: string;
}

export function ShimmerBar({
  value,
  tone = "pulse",
  heightClass = "h-1.5",
  className = "",
  trackClassName = "bg-rule-dark/45",
  shimmer = true,
  ariaLabel,
}: ShimmerBarProps) {
  const reduced = Boolean(useReducedMotion());
  const isIndeterminate = value === undefined;
  const clamped = isIndeterminate ? 100 : Math.max(0, Math.min(100, value));
  const fillColor = SHIMMER_FILL[tone];
  const shimmerClass =
    shimmer && !reduced
      ? tone === "rain"
        ? "rf-frost-shimmer"
        : "rf-shimmer"
      : "";

  return (
    <div
      role="progressbar"
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={isIndeterminate ? undefined : Math.round(clamped)}
      className={`relative w-full overflow-hidden rounded-full ${heightClass} ${trackClassName} ${className}`}
    >
      {isIndeterminate ? (
        <motion.div
          className={`h-full rounded-full ${shimmerClass}`}
          style={{ width: "42%", backgroundColor: fillColor }}
          initial={{ x: "-100%" }}
          animate={reduced ? { x: "70%" } : { x: ["-100%", "245%"] }}
          transition={
            reduced
              ? { duration: 0 }
              : { duration: 1.7, repeat: Infinity, ease: RF_EASE }
          }
        />
      ) : (
        <motion.div
          className={`h-full origin-left rounded-full ${shimmerClass}`}
          style={{ backgroundColor: fillColor }}
          initial={false}
          animate={{ scaleX: clamped / 100 }}
          transition={
            reduced ? { duration: 0 } : { duration: 0.55, ease: RF_EASE }
          }
        />
      )}
    </div>
  );
}
