"use client";

import { ChartNoAxesCombined, CloudRain, Route, Warehouse } from "lucide-react";
import { useEffect, useRef } from "react";
import styles from "./Landing.module.css";

const capabilities = [
  {
    title: "Intelligent fulfilment",
    description: "Coordinate store selection, inventory and picking capacity.",
    Icon: Warehouse,
  },
  {
    title: "Smarter dispatch",
    description: "Synchronize rider availability, assignment and delivery routes.",
    Icon: Route,
  },
  {
    title: "Adaptive recovery",
    description: "Respond to stock-outs, peak demand and unexpected disruptions.",
    Icon: CloudRain,
  },
  {
    title: "Operational visibility",
    description: "Understand delays, workloads and performance in one place.",
    Icon: ChartNoAxesCombined,
  },
];

export function LandingCapabilities() {
  const grid = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add(styles.play);
          observer.unobserve(entry.target);
        }
      }
    }, { threshold: 0.45 });
    for (const child of grid.current!.children) observer.observe(child);
    return () => observer.disconnect();
  }, []);

  return (
    <section id="capabilities" className={styles.capabilities}>
      <div className={styles.wrap}>
        <p>Built for real-world logistics</p>
        <h2>Delivery is more than just <em>distance.</em></h2>
        <div ref={grid} className={styles.grid}>
          {capabilities.map(({ title, description, Icon }) => (
            <article key={title}>
              <h3>{title}</h3>
              <p>{description}</p>
              <div aria-hidden="true">
                <Icon />
                <svg viewBox="0 0 160 64">
                  <path pathLength="100" d="M2 50C55 -25 93 100 150 10" stroke="currentColor" strokeDasharray="1 3" strokeWidth="2" strokeLinecap="round" fill="none" />
                  <circle cx="150" cy="10" r="5" fill="white" stroke="currentColor" strokeWidth="3" />
                </svg>
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
