import { CircleCheck, MapPin, Package, Route, Store, TriangleAlert } from "lucide-react";
import { LandingHeader } from "@/components/layout/LandingHeader";
import { LandingCapabilities } from "./LandingCapabilities";
import styles from "./Landing.module.css";

function Rider() {
  return (
    <svg viewBox="0 0 80 64" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
      <path opacity=".45" d="M12 25h13M3 34h17M9 43h7" />
      <circle cx="30" cy="52" r="7" />
      <circle cx="66" cy="52" r="7" />
      <path d="M20 47q3-12 14-12h9l4 12h8l4-16-3-5h7l3 13q6 1 9 7-15-5-18 6L20 49Z" fill="var(--paper)" />
      <path d="M32 34q4-14 13-17l7 8 9 1-1 4-12-1-5-4-3 7 9 4 2 11h-6l-2-8-11-3Z" fill="var(--mint)" />
      <circle cx="52" cy="13" r="5" />
      <path d="M46 15a7 7 0 1 1 13-5h-8v5Z" fill="var(--pulse)" stroke="var(--pulse)" />
    </svg>
  );
}

function DeliveryMap() {
  return (
    <div className={styles.map} aria-hidden="true">
      <svg viewBox="0 0 600 520" className={styles.streets}>
        <defs>
          <pattern id="blocks" width="190" height="148" patternUnits="userSpaceOnUse" patternTransform="rotate(26)">
            <rect width="190" height="148" fill="#eeeee7" />
            <path d="M0 0H190V148H0Z M0 83H190 M75 0V148 M128 0V83 M0 49H75 M112 83V148 M128 36H190" fill="none" stroke="#fff" strokeWidth="6" />
            <rect x="81" y="6" width="41" height="70" rx="6" fill="#d3e2d5" />
            <path d="M16 9v31h47M121 98h55v38" fill="none" stroke="#e3e5dd" strokeWidth="9" />
          </pattern>
        </defs>
        <rect width="600" height="520" fill="url(#blocks)" />
        <path d="M-10 450 240 178 603 10M-5 55 192 231 608 346M330 550 491 175 565-5" fill="none" stroke="white" strokeWidth="12" />
      </svg>
      <svg viewBox="0 0 600 520">
        <circle cx="300" cy="260" r="211" stroke="currentColor" strokeOpacity=".28" strokeWidth="1.5" strokeDasharray="6 8" fill="none"/>
        <path id="delivery-route" d="M119 377 184 307 250 330 290 244 329 256 382 139 455 156 489 112" fill="none"  strokeLinejoin="round"/>
        <use href="#delivery-route" stroke="white" strokeWidth="10" />
        <use href="#delivery-route" stroke="var(--pulse)" strokeWidth="5" />
      </svg>
      <MapPin className={styles.origin} />
      <MapPin className={styles.destination} />
      <div className={styles.rider}><Rider /></div>
      <div className={styles.customer}><MapPin size={19} />Customer destination</div>
      <div className={styles.assignment}><span><b>Rider assigned</b>On the way to customer</span></div>
      <div className={styles.store}><Store size={24} /><span>Dark Store<b>DS-1 Koramangala</b></span></div>
    </div>
  );
}

const steps = [
  { title: "Item stockout", detail: "detected", icon: <><Package /><TriangleAlert /></> },
  { title: "Alternate", detail: "dark store selected", icon: <><Store /><MapPin /></> },
  { title: "Orders", detail: "re-routed", icon: <Route /> },
  { title: "Rider", detail: "reassigned", icon: <Rider /> },
  { title: "Delivery", detail: "restored", icon: <><Package /><CircleCheck /></> },
];

export function LandingExperienceClient() {
  return (
    <div className={styles.landing}>
      <LandingHeader />
      <main>
        <section className={styles.hero}>
          <div className={styles.wrap}>
            <div className={styles.copy}>
              <h1>Smarter decisions.<br />Smoother <span>deliveries.
                <svg viewBox="0 0 240 24" aria-hidden="true">
                  <path d="M5 19Q110 -3 235 9" stroke="var(--pulse)" strokeWidth="9" strokeLinecap="round" fill="none" />
                </svg>
              </span></h1>
              <p>Rapid Flow brings stores, riders and deliveries together in one intelligent operational network.</p>
            </div>
            <DeliveryMap />
          </div>
        </section>
        <section id="approach" className={styles.approach}>
          <div className={styles.wrap}>
            <h2>One order. A Coordinated network</h2>
            <p>How Rapid Flow keeps urban deliveries running smoothly.</p>
            <ol className={styles.steps}>
              {steps.map(({ title, detail, icon }, index) => (
                <li key={title}>
                  <span aria-hidden="true">0{index + 1}</span>
                  <div aria-hidden="true">{icon}</div>
                  <strong>{title}<br />{detail}</strong>
                </li>
              ))}
            </ol>
          </div>
        </section>
        <LandingCapabilities />
      </main>
    </div>
  );
}
