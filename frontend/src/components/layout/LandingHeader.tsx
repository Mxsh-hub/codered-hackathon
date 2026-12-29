"use client";

import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { ArrowRight, Menu, X } from "lucide-react";
import { useEffect, useState } from "react";
import { HeaderHeartbeat, MagneticButton } from "@/components/ui/kinetic-primitives";
import { APP_FULL_NAME, APP_NAME } from "@/constants";
import styles from "../dashboard/Landing.module.css";

const EASE_OUT: [number, number, number, number] = [0.22, 1, 0.36, 1];

export function LandingHeader() {
  const reduced = Boolean(useReducedMotion());
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 18);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  return (
    <header
      className={`${styles.header} ${scrolled ? styles.headerScrolled : ""}`}
    >
      <div className={styles.headerInner}>
        <div className={styles.headerRow}>
          <Link
            href="/"
            className={styles.brand}
            aria-label={`${APP_NAME} home`}
          >
            <strong>
              <span className={styles.brandDot} aria-hidden="true" />
              {APP_NAME}
            </strong>
            <span className={styles.brandSub}>{APP_FULL_NAME}</span>
          </Link>

          <nav className={styles.navDesktop} aria-label="Landing navigation">
            <a href="#approach" className={styles.navLink}>
              Approach
            </a>
            <a href="#capabilities" className={styles.navLink}>
              Capabilities
            </a>
            <Link href="/business" className={styles.navLink}>
              For Business
            </Link>
            <Link href="/order" className={styles.navLink}>
              Customer Demo
            </Link>
            <Link href="/rider" className={styles.navLink}>
              Rider
            </Link>
            <MagneticButton>
              <Link
                href="/ops"
                className={`${styles.navCta} rf-cta-sheen`}
              >
                Control Tower
                <ArrowRight size={16} className={styles.navCtaArrow} aria-hidden="true" />
              </Link>
            </MagneticButton>
          </nav>

          <div className={styles.navMobileActions}>
            <Link
              href="/ops"
              className={`${styles.navCtaMobile} rf-cta-sheen`}
            >
              Control Tower
              <ArrowRight size={14} aria-hidden="true" />
            </Link>
            <button
              type="button"
              className={styles.menuToggle}
              aria-expanded={menuOpen}
              aria-controls="landing-mobile-menu"
              aria-label={menuOpen ? "Close navigation menu" : "Open navigation menu"}
              onClick={() => setMenuOpen((prev) => !prev)}
            >
              {menuOpen ? <X size={19} aria-hidden="true" /> : <Menu size={19} aria-hidden="true" />}
            </button>
          </div>
        </div>

        <AnimatePresence initial={false}>
          {menuOpen ? (
            <motion.div
              id="landing-mobile-menu"
              className={styles.mobileDrawer}
              initial={reduced ? { opacity: 1 } : { height: 0, opacity: 0 }}
              animate={reduced ? { opacity: 1 } : { height: "auto", opacity: 1 }}
              exit={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
              transition={{ duration: reduced ? 0 : 0.26, ease: EASE_OUT }}
            >
              <nav aria-label="Mobile landing navigation" className={styles.mobileDrawerNav}>
                <a
                  href="#approach"
                  className={styles.mobileDrawerLink}
                  onClick={() => setMenuOpen(false)}
                >
                  <span>Approach</span>
                  <ArrowRight size={14} aria-hidden="true" />
                </a>
                <a
                  href="#capabilities"
                  className={styles.mobileDrawerLink}
                  onClick={() => setMenuOpen(false)}
                >
                  <span>Capabilities</span>
                  <ArrowRight size={14} aria-hidden="true" />
                </a>
                <Link
                  href="/business"
                  className={styles.mobileDrawerLink}
                  onClick={() => setMenuOpen(false)}
                >
                  <span>For Business</span>
                  <ArrowRight size={14} aria-hidden="true" />
                </Link>
                <Link
                  href="/order"
                  className={styles.mobileDrawerLink}
                  onClick={() => setMenuOpen(false)}
                >
                  <span>Customer Demo</span>
                  <ArrowRight size={14} aria-hidden="true" />
                </Link>
                <Link
                  href="/rider"
                  className={styles.mobileDrawerLink}
                  onClick={() => setMenuOpen(false)}
                >
                  <span>Rider PWA</span>
                  <ArrowRight size={14} aria-hidden="true" />
                </Link>
                <Link
                  href="/picker"
                  className={styles.mobileDrawerLink}
                  onClick={() => setMenuOpen(false)}
                >
                  <span>Picker Handheld</span>
                  <ArrowRight size={14} aria-hidden="true" />
                </Link>
              </nav>
            </motion.div>
          ) : null}
        </AnimatePresence>

        <HeaderHeartbeat tone="marigold" className="!inset-x-5" />
      </div>
    </header>
  );
}
