"use client";

import Link from "next/link";
import {
  MotionConfig,
  motion,
  useMotionValueEvent,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
} from "framer-motion";
import { ArrowRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { LandingHeader } from "@/components/layout/LandingHeader";
import {
  AmbientMeshBackdrop,
  InfiniteMarquee,
  KineticCursor,
  KineticTextReveal,
  MagneticButton,
} from "@/components/ui/kinetic-primitives";
import {
  AnimatedNumber,
  PulseBeacon,
  ScrollProgressBar,
} from "@/components/ui/motion-primitives";
import { APP_FULL_NAME, APP_NAME } from "@/constants";
import { HeroCityDiorama3D } from "./HeroCityDiorama3D";
import { LandingCapabilities } from "./LandingCapabilities";
import { ScrollStorySection } from "./ScrollStorySection";
import styles from "./Landing.module.css";

const EASE_OUT: [number, number, number, number] = [0.22, 1, 0.36, 1];

const MARQUEE_TOP = [
  "HIGHS MILP SOLVER · 3.3ms",
  "CONFORMAL 80% CI",
  "O(1) SKU FAILOVER",
  "HAWKES BURST λ(t)",
  "≤18 km/h MONSOON CAP",
  "FROZEN -18°C ≤8m",
];

const MARQUEE_BOTTOM = [
  "MCP 2026-07-28",
  "MULTI-CITY TWIN",
  "5 DARK STORE HUBS",
  "GLASS-BOX ENGINE X-RAY",
  "FEFO PICK CAPACITY",
  "LIVE EV DISPATCH",
];

const SURFACES = [
  {
    code: "01",
    href: "/ops",
    route: "/ops",
    title: "Operations Control Tower",
    tag: "Operations desk",
    description:
      "Command live Bengaluru maps, incident queues, fleet health and scenario simulations.",
    sweep: "amber" as const,
  },
  {
    code: "02",
    href: "/ops?tab=engine-xray",
    route: "/ops?tab=engine-xray",
    title: "Engine X-Ray",
    tag: "Glass-box solver",
    description:
      "Inspect MILP dispatch ticks, Hawkes demand bursts, safety caps and conformal ETA bands.",
    sweep: "teal" as const,
  },
  {
    code: "03",
    href: "/order",
    route: "/order",
    title: "Customer Checkout",
    tag: "Live shopper flow",
    description:
      "Interactive cart with live conformal ETA windows, flex nudges and O(1) SKU substitution.",
    sweep: "mint" as const,
  },
  {
    code: "04",
    href: "/rider",
    route: "/rider",
    title: "Rider PWA",
    tag: "Field courier app",
    description:
      "Active trip monitor, SLA countdown ring, weather-adjusted telemetry and breakdown rescue.",
    sweep: "rain" as const,
  },
  {
    code: "05",
    href: "/picker",
    route: "/picker",
    title: "Picker Handheld",
    tag: "Dark-store terminal",
    description:
      "JIT and FEFO bay queues, frozen -18°C thermal-cap guards and near-expiry bundle nudges.",
    sweep: "ivory" as const,
  },
];

export function LandingExperienceClient() {
  const reduced = Boolean(useReducedMotion());
  const heroRef = useRef<HTMLElement>(null);
  const footerStageRef = useRef<HTMLElement>(null);

  const [metricsMounted, setMetricsMounted] = useState(false);
  const [heroScroll, setHeroScroll] = useState(0);

  // Trigger smooth hero metric count-up on mount
  useEffect(() => {
    const id = window.requestAnimationFrame(() => setMetricsMounted(true));
    return () => window.cancelAnimationFrame(id);
  }, []);

  // Scroll-driven 3D diorama dolly & rotation
  const { scrollYProgress: heroRawProgress } = useScroll({
    target: heroRef,
    offset: ["start start", "end start"],
  });
  const heroSmooth = useSpring(heroRawProgress, {
    stiffness: 180,
    damping: 28,
    restDelta: 0.002,
  });

  useMotionValueEvent(heroSmooth, "change", (latest) => {
    if (reduced) return;
    const rounded = Math.round(Math.max(0, Math.min(1, latest)) * 200) / 200;
    setHeroScroll((prev) => (prev === rounded ? prev : rounded));
  });

  const dioramaParallaxY = useTransform(heroSmooth, [0, 1], [0, -34]);
  const coordParallaxY = useTransform(heroSmooth, [0, 1], [0, -48]);
  const scrollCueOpacity = useTransform(heroRawProgress, [0, 0.14], [1, 0]);

  // Footer massive watermark scroll parallax
  const { scrollYProgress: footerRawProgress } = useScroll({
    target: footerStageRef,
    offset: ["start end", "end end"],
  });
  const footerSmooth = useSpring(footerRawProgress, {
    stiffness: 150,
    damping: 26,
  });
  const watermarkX = useTransform(footerSmooth, [0, 1], [-46, 22]);
  const watermarkY = useTransform(footerSmooth, [0, 1], [34, 0]);

  return (
    <MotionConfig reducedMotion="user">
      <div className={styles.landing}>
        <KineticCursor />
        <ScrollProgressBar />
        <LandingHeader />

        <main>
          {/* EXPANSIVE HERO STAGE */}
          <section ref={heroRef} className={styles.hero}>
            <AmbientMeshBackdrop variant="light" />
            <div className={styles.heroDotGrid} aria-hidden="true" />
            <motion.span
              className={styles.heroCoord}
              aria-hidden="true"
              style={reduced ? undefined : { y: coordParallaxY }}
            >
              12.9352° N · 77.6245° E · BLR-SE
            </motion.span>

            <div className={styles.heroWrap}>
              <div className={styles.heroGrid}>
                <div className={styles.copy}>
                  <motion.div
                    className={styles.heroEyebrow}
                    initial={reduced ? false : { opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.48, ease: EASE_OUT }}
                  >
                    <PulseBeacon tone="ok" size="sm" />
                    <span>SE Bengaluru Quick-Commerce Network</span>
                    <span className={styles.heroEyebrowSep} aria-hidden="true" />
                    <span className={styles.heroEyebrowLive}>Live Twin</span>
                  </motion.div>

                  <h1 className={styles.heroTitle}>
                    <span className={styles.heroTitleLine}>
                      <KineticTextReveal text="Smarter decisions." />
                    </span>
                    <span className={styles.heroTitleSecond}>
                      <KineticTextReveal text="Smoother" delay={0.14} />{" "}
                      <span className={styles.heroUnderlineWrap}>
                        <KineticTextReveal text="deliveries." delay={0.22} />
                        <svg
                          viewBox="0 0 280 28"
                          className={styles.heroUnderlineSvg}
                          aria-hidden="true"
                        >
                          <defs>
                            <filter id="rfBrushGlow" x="-15%" y="-80%" width="130%" height="260%">
                              <feGaussianBlur stdDeviation="3.4" result="blur" />
                              <feMerge>
                                <feMergeNode in="blur" />
                                <feMergeNode in="SourceGraphic" />
                              </feMerge>
                            </filter>
                          </defs>
                          {/* Soft luminous aura underline */}
                          <motion.path
                            d="M5 20 Q130 0 275 11"
                            stroke="#f5c869"
                            strokeWidth="12"
                            strokeOpacity="0.48"
                            strokeLinecap="round"
                            fill="none"
                            filter="url(#rfBrushGlow)"
                            initial={reduced ? { pathLength: 1 } : { pathLength: 0 }}
                            animate={{ pathLength: 1 }}
                            transition={{
                              duration: reduced ? 0 : 0.92,
                              delay: reduced ? 0 : 0.48,
                              ease: EASE_OUT,
                            }}
                          />
                          {/* Crisp marigold foreground stroke */}
                          <motion.path
                            d="M5 20 Q130 0 275 11"
                            stroke="#e5ad48"
                            strokeWidth="7.5"
                            strokeLinecap="round"
                            fill="none"
                            initial={reduced ? { pathLength: 1 } : { pathLength: 0 }}
                            animate={{ pathLength: 1 }}
                            transition={{
                              duration: reduced ? 0 : 0.85,
                              delay: reduced ? 0 : 0.5,
                              ease: EASE_OUT,
                            }}
                          />
                        </svg>
                      </span>
                    </span>
                  </h1>

                  <motion.p
                    className={styles.heroSub}
                    initial={reduced ? false : { opacity: 0, y: 16 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.54, delay: 0.24, ease: EASE_OUT }}
                  >
                    {APP_NAME} brings stores, riders and deliveries together in one
                    intelligent operational network.
                  </motion.p>

                  <motion.div
                    className={styles.heroCtas}
                    initial={reduced ? false : { opacity: 0, y: 16 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.52, delay: 0.34, ease: EASE_OUT }}
                  >
                    <MagneticButton>
                      <Link
                        href="/ops"
                        className={`${styles.ctaPrimary} rf-cta-sheen`}
                        data-cursor="LAUNCH"
                      >
                        Launch Control Tower
                        <ArrowRight size={18} className={styles.ctaArrow} aria-hidden="true" />
                      </Link>
                    </MagneticButton>
                    <Link
                      href="/order"
                      className={styles.ctaSecondary}
                      data-cursor="DEMO"
                    >
                      Try Live Checkout
                    </Link>
                  </motion.div>

                  <motion.dl
                    className={styles.heroMetrics}
                    aria-label="System performance profile"
                    initial={reduced ? false : { opacity: 0, y: 14 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.52, delay: 0.44, ease: EASE_OUT }}
                  >
                    <div className={styles.heroMetricItem}>
                      <dt className={styles.heroMetricLabel}>dark store hubs</dt>
                      <dd className={styles.heroMetricValue}>
                        <AnimatedNumber
                          value={metricsMounted || reduced ? 5 : 0}
                          flashTone="none"
                        />
                      </dd>
                    </div>
                    <div className={styles.heroMetricItem}>
                      <dt className={styles.heroMetricLabel}>target SLA</dt>
                      <dd className={styles.heroMetricValue}>
                        <span>&lt;</span>
                        <AnimatedNumber
                          value={metricsMounted || reduced ? 10 : 0}
                          flashTone="none"
                        />
                        <span className={styles.heroMetricUnit}>min</span>
                      </dd>
                    </div>
                    <div className={styles.heroMetricItem}>
                      <dt className={styles.heroMetricLabel}>dispatch tick</dt>
                      <dd className={styles.heroMetricValue}>
                        <AnimatedNumber
                          value={metricsMounted || reduced ? 3.3 : 0}
                          decimals={1}
                          flashTone="none"
                        />
                        <span className={styles.heroMetricUnit}>ms</span>
                      </dd>
                    </div>
                    <div className={styles.heroMetricItem}>
                      <dt className={styles.heroMetricLabel}>failover swaps</dt>
                      <dd className={styles.heroMetricValue}>O(1)</dd>
                    </div>
                  </motion.dl>
                </div>

                <motion.div
                  className={styles.heroVisual}
                  initial={reduced ? false : { opacity: 0, scale: 0.96, y: 18 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  transition={{ duration: 0.78, delay: 0.14, ease: EASE_OUT }}
                  style={reduced ? undefined : { y: dioramaParallaxY }}
                >
                  <HeroCityDiorama3D scrollProgress={heroScroll} />
                </motion.div>
              </div>
            </div>

            <motion.div
              className={styles.heroScrollCue}
              aria-hidden="true"
              style={reduced ? undefined : { opacity: scrollCueOpacity }}
            >
              <span>Scroll</span>
              <span className={styles.heroScrollLine} />
            </motion.div>
          </section>

          {/* DUAL-ROW KINETIC MARQUEE RIBBON */}
          <div className={styles.marqueeStage} aria-label="Engine architecture capabilities">
            <div className={styles.marqueeTilt}>
              <div className={styles.marqueeRowDark}>
                <InfiniteMarquee
                  speedSec={32}
                  items={MARQUEE_TOP.map((label) => (
                    <span key={label} className={styles.marqueeItem}>
                      <span>{label}</span>
                      <span className={styles.marqueeSepDark} aria-hidden="true" />
                    </span>
                  ))}
                />
              </div>
              <div className={styles.marqueeRowGold}>
                <InfiniteMarquee
                  speedSec={28}
                  reverse
                  items={MARQUEE_BOTTOM.map((label) => (
                    <span key={label} className={styles.marqueeItem}>
                      <span>{label}</span>
                      <span className={styles.marqueeSepGold} aria-hidden="true" />
                    </span>
                  ))}
                />
              </div>
            </div>
          </div>

          {/* PINNED THEATRICAL SCROLLYTELLING CITY MORPH */}
          <div id="approach" className={styles.approachAnchor}>
            <ScrollStorySection />
          </div>

          {/* INTERACTIVE SPOTLIGHT CAPABILITIES BENTO */}
          <LandingCapabilities />

          {/* CINEMATIC LAUNCHPAD & PARALLAX WATERMARK FOOTER */}
          <section
            ref={footerStageRef}
            id="surfaces"
            className={styles.surfaces}
          >
            <div className={styles.surfacesGlowA} aria-hidden="true" />
            <div className={styles.surfacesGlowB} aria-hidden="true" />

            <div className={styles.wrap}>
              <div className={styles.surfacesHead}>
                <div>
                  <p className={styles.surfacesEyebrow}>
                    <PulseBeacon tone="pulse" size="xs" />
                    Interactive workspaces
                  </p>
                  <h2 className={styles.surfacesHeading}>
                    {`Explore every surface of ${APP_NAME}.`}
                  </h2>
                </div>
                <p className={styles.surfacesSub}>
                  Step straight into the live command tower, inspect every solver
                  constraint, or test how shoppers, riders and pickers stay
                  synchronized in real time.
                </p>
              </div>

              <div className={styles.surfaceList}>
                {SURFACES.map((surface) => (
                  <Link
                    key={surface.route}
                    href={surface.href}
                    className={styles.surfaceRow}
                    data-cursor="LAUNCH"
                  >
                    <span
                      className={`${styles.surfaceRowSweep} ${styles[`surfaceSweep_${surface.sweep}`]}`}
                      aria-hidden="true"
                    />
                    <span className={styles.surfaceRowNum}>{surface.code}</span>
                    <div className={styles.surfaceRowMain}>
                      <span className={styles.surfaceRowTitle}>{surface.title}</span>
                      <span className={styles.surfaceRowTag}>{surface.tag}</span>
                    </div>
                    <p className={styles.surfaceRowDesc}>{surface.description}</p>
                    <div className={styles.surfaceRowMeta}>
                      <span className={styles.surfaceRowRoute}>{surface.route}</span>
                    </div>
                    <span className={styles.surfaceRowArrowWrap} aria-hidden="true">
                      <ArrowRight size={24} className={styles.surfaceRowArrow} />
                    </span>
                  </Link>
                ))}
              </div>
            </div>

            <div className={styles.watermarkWrap} aria-hidden="true">
              <motion.div
                className={styles.watermarkText}
                style={reduced ? undefined : { x: watermarkX, y: watermarkY }}
              >
                {APP_NAME}
              </motion.div>
            </div>

            <div className={styles.wrap}>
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
                  <Link href="/ops?tab=engine-xray">Engine X-Ray</Link>
                  <span className={styles.footerRegion}>
                    <PulseBeacon tone="ok" size="xs" />
                    SE Bengaluru · 5 hubs
                  </span>
                </div>
              </footer>
            </div>
          </section>
        </main>
      </div>
    </MotionConfig>
  );
}
