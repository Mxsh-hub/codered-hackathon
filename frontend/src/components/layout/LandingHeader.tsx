"use client";

import Link from "next/link";
import { ArrowRight, Menu, X } from "lucide-react";
import { useEffect, useState } from "react";
import { APP_FULL_NAME, APP_NAME } from "@/constants";
import styles from "../dashboard/Landing.module.css";

export function LandingHeader() {
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 14);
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
      <div className={styles.wrap}>
        <Link href="/" className={styles.brand} aria-label={`${APP_NAME} home`}>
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
          <Link href="/order" className={styles.navLink}>
            Customer Demo
          </Link>
          <Link href="/rider" className={styles.navLink}>
            Rider
          </Link>
          <Link href="/ops" className={styles.navCta}>
            Control Tower
            <ArrowRight size={17} className={styles.navCtaArrow} aria-hidden="true" />
          </Link>
        </nav>

        <div className={styles.navMobileActions}>
          <Link href="/ops" className={styles.navCtaMobile}>
            Control Tower
            <ArrowRight size={15} aria-hidden="true" />
          </Link>
          <button
            type="button"
            className={styles.menuToggle}
            aria-expanded={menuOpen}
            aria-controls="landing-mobile-menu"
            aria-label={menuOpen ? "Close navigation menu" : "Open navigation menu"}
            onClick={() => setMenuOpen((prev) => !prev)}
          >
            {menuOpen ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
          </button>
        </div>
      </div>

      {menuOpen ? (
        <div id="landing-mobile-menu" className={styles.mobileDrawer}>
          <div className={styles.wrap}>
            <nav aria-label="Mobile landing navigation" className={styles.mobileDrawerNav}>
              <a
                href="#approach"
                className={styles.mobileDrawerLink}
                onClick={() => setMenuOpen(false)}
              >
                Approach
              </a>
              <a
                href="#capabilities"
                className={styles.mobileDrawerLink}
                onClick={() => setMenuOpen(false)}
              >
                Capabilities
              </a>
              <Link
                href="/order"
                className={styles.mobileDrawerLink}
                onClick={() => setMenuOpen(false)}
              >
                Customer Demo
              </Link>
              <Link
                href="/rider"
                className={styles.mobileDrawerLink}
                onClick={() => setMenuOpen(false)}
              >
                Rider PWA
              </Link>
              <Link
                href="/picker"
                className={styles.mobileDrawerLink}
                onClick={() => setMenuOpen(false)}
              >
                Picker Handheld
              </Link>
            </nav>
          </div>
        </div>
      ) : null}
    </header>
  );
}
