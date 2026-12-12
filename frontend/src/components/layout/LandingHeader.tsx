import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { APP_FULL_NAME, APP_NAME } from "@/constants";
import styles from "../dashboard/Landing.module.css";

export function LandingHeader() {
  return (
    <header className={styles.header}>
      <div className={styles.wrap}>
        <div className={styles.brand}>
          <strong>{APP_NAME}</strong>
          <span>{APP_FULL_NAME}</span>
        </div>
        <nav aria-label="Landing navigation">
          <a href="#approach">Approach</a>
          <a href="#capabilities">Capabilities</a>
          <Link href="/ops">Control Tower <ArrowRight size={18} aria-hidden /></Link>
        </nav>
      </div>
    </header>
  );
}
