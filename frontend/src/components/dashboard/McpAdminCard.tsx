"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Check,
  CheckCircle2,
  Copy,
  Info,
  Lock,
  Plug,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { TELEMETRY_TONE_BADGE } from "@/constants";
import { cn } from "@/lib";

const RF_EASE = [0.22, 1, 0.36, 1] as const;

const MCP_ENDPOINT_URL =
  process.env.NEXT_PUBLIC_MCP_URL?.trim() || "http://localhost:8002/mcp";

const MCP_APP_RESOURCE_URI = "ui://rapidflow/roi-scorecard.html";

const POLICY_BADGES = [
  {
    label: "2026-07-28 Stateless HTTP",
    tone: TELEMETRY_TONE_BADGE.healthy,
  },
  {
    label: "Read-Only / Sandbox + MRTR",
    tone: TELEMETRY_TONE_BADGE.warning,
  },
  {
    label: "RFC 9728 OAuth 2.1",
    tone: TELEMETRY_TONE_BADGE.neutral,
  },
] as const;

const GUARDRAIL_CHECKS = [
  {
    title: "No token passthrough",
    detail:
      "Rejects forwarded external access tokens so Rapid Flow only validates its own issued credentials.",
  },
  {
    title: "JWT-only tenant_id",
    detail:
      "Tenant scope is derived from the verified Bearer JWT claim; conflicting tool arguments are rejected.",
  },
  {
    title: "< 2 KB summaries",
    detail:
      "Tool payloads are row-capped, sanitized of PII, and bounded to compact operational summaries.",
  },
  {
    title: "No Sampling/Roots/Logging",
    detail:
      "Server disables deprecated client Sampling, Roots, and Logging callbacks for predictable isolation.",
  },
] as const;

export function McpAdminCard() {
  const [copiedTarget, setCopiedTarget] = useState<"url" | "config" | null>(
    null,
  );
  const [copyError, setCopyError] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const clientConfigJson = useMemo(
    () =>
      JSON.stringify(
        {
          mcpServers: {
            rapidflow: {
              url: MCP_ENDPOINT_URL,
              headers: {
                Authorization: "Bearer <YOUR_TENANT_JWT>",
              },
            },
          },
        },
        null,
        2,
      ),
    [],
  );

  const handleCopy = async (text: string, target: "url" | "config") => {
    setCopyError(null);
    try {
      if (typeof navigator === "undefined" || !navigator.clipboard) {
        throw new Error("Clipboard API unavailable in this browser context.");
      }
      await navigator.clipboard.writeText(text);
      setCopiedTarget(target);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        setCopiedTarget(null);
        timerRef.current = null;
      }, 2000);
    } catch {
      setCopiedTarget(null);
      setCopyError(
        "Could not copy automatically. Select and copy the value manually.",
      );
    }
  };

  return (
    <motion.section
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.28, ease: RF_EASE }}
      aria-labelledby="mcp-admin-heading"
      className="space-y-4 rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)] transition-shadow hover:shadow-[0_6px_18px_rgba(25,44,38,0.06)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-rule-dark pb-4">
        <div className="flex items-start gap-2.5">
          <Plug className="mt-0.5 h-4 w-4 text-teal-text" aria-hidden="true" />
          <div>
            <h2
              id="mcp-admin-heading"
              className="font-display text-[15px] font-semibold text-surface"
            >
              Rapid Flow MCP Admin &amp; Connector Settings
            </h2>
            <p className="text-[13px] text-soft-dark">
              Stateless Streamable HTTP endpoint for Claude and Antigravity
              agent connectors with MRTR sandbox guardrails.
            </p>
          </div>
        </div>

        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium",
            TELEMETRY_TONE_BADGE.healthy,
          )}
        >
          <ShieldCheck className="h-3 w-3" aria-hidden="true" />
          Port 8002 isolated
        </span>
      </div>

      {/* Capability & MCP App Status Badges */}
      <div className="flex flex-wrap items-center gap-2">
        {POLICY_BADGES.map((badge) => (
          <span
            key={badge.label}
            className={cn(
              "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium",
              badge.tone,
            )}
          >
            {badge.label}
          </span>
        ))}
        <span
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border border-rule-dark bg-mint px-2.5 py-0.5 text-[11px] font-medium text-surface",
          )}
        >
          <span
            className="h-1.5 w-1.5 rounded-full bg-ok-text"
            aria-hidden="true"
          />
          <span>MCP App:</span>
          <code className="font-mono text-[11px]">{MCP_APP_RESOURCE_URI}</code>
          <span className="text-ok-text">· Static resource</span>
        </span>
      </div>

      {/* Endpoint URL + 1-click copy */}
      <div className="rounded-[8px] border border-rule-dark bg-track-dark p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <p className="text-[12px] font-medium text-soft-dark">
              MCP endpoint URL (Port 8002)
            </p>
            <code className="mt-1 block truncate font-mono text-[13px] font-medium text-surface">
              {MCP_ENDPOINT_URL}
            </code>
          </div>
          <motion.button
            type="button"
            whileTap={{ scale: 0.96 }}
            onClick={() => void handleCopy(MCP_ENDPOINT_URL, "url")}
            aria-label="Copy MCP endpoint URL"
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] bg-forest px-3 text-[13px] font-medium text-sidebar-ink transition-colors hover:bg-surface"
          >
            <AnimatePresence mode="wait" initial={false}>
              {copiedTarget === "url" ? (
                <motion.span
                  key="url-copied"
                  initial={{ opacity: 0, scale: 0.85 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.85 }}
                  transition={{ duration: 0.14 }}
                  className="inline-flex items-center gap-1.5"
                >
                  <Check className="h-3.5 w-3.5 text-pulse" aria-hidden="true" />
                  Copied
                </motion.span>
              ) : (
                <motion.span
                  key="url-copy"
                  initial={{ opacity: 0, scale: 0.85 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.85 }}
                  transition={{ duration: 0.14 }}
                  className="inline-flex items-center gap-1.5"
                >
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  Copy URL
                </motion.span>
              )}
            </AnimatePresence>
          </motion.button>
        </div>
        <p className="mt-2 text-[11px] text-soft-dark">
          Configured via{" "}
          <code className="rounded bg-panel-dark px-1 py-0.5 font-mono text-[11px] text-surface">
            NEXT_PUBLIC_MCP_URL
          </code>
          . Zero secrets or tokens are embedded in browser environment
          variables.
        </p>
      </div>

      {/* Honest local-preview isolation note */}
      <div className="flex items-start gap-2.5 rounded-[8px] border border-rule-dark bg-mint p-3.5 text-[12px] leading-relaxed text-surface">
        <Info
          className="mt-0.5 h-4 w-4 shrink-0 text-teal-text"
          aria-hidden="true"
        />
        <p>
          <span className="font-semibold">Local preview status:</span> Rapid
          Flow&apos;s MCP server runs as a dedicated process on Port{" "}
          <code className="font-mono font-semibold">8002</code> and is never
          mounted inside the Port{" "}
          <code className="font-mono font-semibold">8000</code> hot checkout or
          dispatch path. Start the Port{" "}
          <code className="font-mono font-semibold">8002</code> server locally
          before connecting external agents; this card displays static connector
          metadata and does not poll MCP live.
        </p>
      </div>

      {/* Compact Claude / Antigravity JSON config snippet */}
      <div className="rounded-[8px] border border-rule-dark bg-track-dark p-3.5">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[12px] font-medium text-surface">
            <Terminal
              className="h-3.5 w-3.5 text-teal-text"
              aria-hidden="true"
            />
            Sample Claude / Antigravity connector config (no secrets)
          </div>
          <motion.button
            type="button"
            whileTap={{ scale: 0.96 }}
            onClick={() => void handleCopy(clientConfigJson, "config")}
            aria-label="Copy sample connector JSON"
            className="inline-flex h-7 items-center gap-1 rounded-[7px] border border-rule-dark bg-panel-dark px-2.5 text-[12px] font-medium text-surface transition-colors hover:border-forest"
          >
            <AnimatePresence mode="wait" initial={false}>
              {copiedTarget === "config" ? (
                <motion.span
                  key="cfg-copied"
                  initial={{ opacity: 0, scale: 0.85 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.85 }}
                  transition={{ duration: 0.14 }}
                  className="inline-flex items-center gap-1"
                >
                  <Check className="h-3 w-3 text-ok-text" aria-hidden="true" />
                  Copied JSON
                </motion.span>
              ) : (
                <motion.span
                  key="cfg-copy"
                  initial={{ opacity: 0, scale: 0.85 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.85 }}
                  transition={{ duration: 0.14 }}
                  className="inline-flex items-center gap-1"
                >
                  <Copy className="h-3 w-3" aria-hidden="true" />
                  Copy JSON
                </motion.span>
              )}
            </AnimatePresence>
          </motion.button>
        </div>
        <pre className="overflow-x-auto rounded-[6px] border border-rule-dark bg-forest p-3 font-mono text-[11.5px] leading-relaxed text-sidebar-ink">
          <code>{clientConfigJson}</code>
        </pre>
        <p className="mt-2 text-[11px] text-soft-dark">
          Replace{" "}
          <code className="rounded bg-panel-dark px-1 py-0.5 font-mono text-[11px] text-surface">
            &lt;YOUR_TENANT_JWT&gt;
          </code>{" "}
          inside your local MCP client config only — never commit credentials to
          source control.
        </p>
      </div>

      {/* Audit & MRTR policy guardrails checklist */}
      <div className="space-y-2.5 border-t border-rule-dark pt-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="inline-flex items-center gap-1.5 text-[12px] font-medium text-soft-dark">
            <Lock className="h-3.5 w-3.5 text-teal-text" aria-hidden="true" />
            Recent audit &amp; MRTR policy guardrails
          </p>
          <span className="text-[11px] text-soft-dark">
            Write tools require HMAC-bound MRTR approval token
          </span>
        </div>

        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {GUARDRAIL_CHECKS.map((item, idx) => (
            <motion.li
              key={item.title}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.2, delay: idx * 0.04, ease: RF_EASE }}
              whileHover={{ y: -1 }}
              className="flex items-start gap-2 rounded-[10px] border border-rule-dark bg-track-dark p-2.5 transition-colors hover:border-forest/45"
            >
              <CheckCircle2
                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ok-text"
                aria-hidden="true"
              />
              <div>
                <p className="text-[12px] font-semibold text-surface">
                  {item.title}
                </p>
                <p className="text-[11px] leading-snug text-soft-dark">
                  {item.detail}
                </p>
              </div>
            </motion.li>
          ))}
        </ul>
      </div>

      {copyError && (
        <p className="text-[12px] text-alarm" role="status">
          {copyError}
        </p>
      )}
      {copiedTarget && (
        <p className="sr-only" role="status">
          {copiedTarget === "url"
            ? "MCP endpoint URL copied to clipboard."
            : "Sample connector JSON copied to clipboard."}
        </p>
      )}
    </motion.section>
  );
}
