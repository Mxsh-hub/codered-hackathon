"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ArrowRight,
  MapPin,
  Package,
  ReceiptIndianRupee,
  Store,
  CheckCircle2,
  Link2,
  LockKeyhole,
  Trash2,
} from "lucide-react";
import { field, primary } from "./shared";

type Preview = {
  host: string;
  importedAt: string;
  count: number;
  columns: string[];
  rows: string[][];
};

async function importRequest(
  method: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<Preview | null> {
  const response = await fetch("/business/import", {
    method,
    signal,
    cache: "no-store",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result?.error || "Couldn’t access your import. Please try again.");
  return result;
}

type ImportProps = {
  demoURL: string;
  demoKey: string;
  sample: { name: string; orders: number; areas: number; total: string };
};

export function BusinessImport({ demoURL, demoKey, sample }: ImportProps) {
  const importButton = useRef<HTMLButtonElement>(null);
  const results = useRef<HTMLElement>(null);
  const [url, setUrl] = useState("");
  const [key, setKey] = useState("");
  const [bearer, setBearer] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pending, setPending] = useState<"GET" | "POST" | "DELETE" | null>("GET");
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    importRequest("GET", undefined, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setPreview(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("Couldn’t load your previous import. Refresh to retry.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setPending(null);
      });
    return () => controller.abort();
  }, []);

  async function update(method: "POST" | "DELETE") {
    if (pending) return;
    if (
      method === "DELETE" &&
      !window.confirm("Delete the saved data from Rapid Flow? Your own system won’t change.")
    )
      return;
    setError("");
    setPending(method);
    try {
      const data = await importRequest(
        method,
        method === "POST" ? { url: url.trim(), key: key.trim(), bearer } : undefined,
      );
      setPreview(data);
      if (data) requestAnimationFrame(() => results.current?.scrollIntoView({ block: "start" }));
      setKey("");
      setBearer(false);
      if (method === "DELETE") setUrl("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t complete this request. Please try again.");
    } finally {
      setPending(null);
    }
  }

  return (
    <main className="biz-wrap pb-12">
      <div className="biz-import">
        <form
          className="biz-card flex min-w-0 flex-col p-5 sm:p-6"
          onSubmit={(e) => {
            e.preventDefault();
            void update("POST");
          }}
        >
          <h2 className="mb-4 text-lg">Connect your API</h2>
          <fieldset
            className="flex min-w-0 flex-1 flex-col gap-4 text-sm font-semibold"
            disabled={!!pending}
          >
            <label className="block">
              API URL
              <span className="relative block">
                <Link2
                  size={18}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-teal-text"
                />
                <input
                  required
                  type="url"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="https://api.yourstore.com/orders"
                  maxLength={4096}
                  className={field + " pl-10"}
                  value={url}
                  onChange={(e) => {
                    setUrl(e.target.value);
                    setKey("");
                    setBearer(false);
                    setError("");
                  }}
                />
              </span>
            </label>
            <label className="block">
              API key <span className="font-normal text-soft-dark">(optional)</span>
              <span className="relative block">
                <LockKeyhole
                  size={16}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-teal-text"
                />
                <input
                  type="password"
                  autoComplete="off"
                  placeholder="Only if your API needs a key"
                  className={field + " pl-10"}
                  maxLength={4096}
                  value={key}
                  onChange={(e) => {
                    setKey(e.target.value);
                    setError("");
                  }}
                />
              </span>
            </label>
            {url === demoURL ? (
              <p className="text-sm font-normal text-soft-dark">
                Demo key <code className="select-all font-semibold text-teal-text">{demoKey}</code>
              </p>
            ) : (
              key && (
                <label className="flex items-center gap-2 font-normal text-soft-dark">
                  <input type="checkbox" checked={bearer} onChange={(e) => setBearer(e.target.checked)} />
                  Use a Bearer token
                </label>
              )
            )}
            {error && (
              <p role="alert" className="biz-error">
                {error}
              </p>
            )}
            <button ref={importButton} className={primary + " mt-auto"}>
              <ArrowDownToLine size={18} />
              {pending === "POST" ? "Importing…" : "Import data"}
            </button>
          </fieldset>
          <p className="mt-3 text-center text-[13px] text-soft-dark">
            {preview
              ? "A new import replaces the saved data."
              : "We save a copy of the data your API returns."}{" "}
            Your key isn’t saved.
          </p>
        </form>
        <aside className="biz-card flex min-w-0 flex-col p-5 sm:p-6" aria-label="Sample business">
          <div className="flex items-center gap-3">
            <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-mint text-teal-text">
              <Store size={21} />
            </span>
            <div>
              <h2 className="text-lg leading-tight">{sample.name}</h2>
              <p className="mt-0.5 text-sm text-soft-dark">Grocery · Bengaluru</p>
            </div>
            <span className="ml-auto rounded-full border border-rule-dark bg-track-dark px-2.5 py-1 text-xs font-medium">
              Demo
            </span>
          </div>
          <dl className="my-5 divide-y divide-rule-dark rounded-xl border border-rule-dark bg-track-dark px-4">
            <div>
              <dt>
                <Package />
                <span>
                  <span className="max-[760px]:hidden">Sample </span>orders
                </span>
              </dt>
              <dd>{sample.orders}</dd>
            </div>
            <div>
              <dt>
                <MapPin />
                <span>
                  <span className="max-[760px]:hidden">Delivery </span>areas
                </span>
              </dt>
              <dd>{sample.areas}</dd>
            </div>
            <div>
              <dt>
                <ReceiptIndianRupee />
                <span>
                  <span className="max-[760px]:hidden">Order </span>value
                </span>
              </dt>
              <dd>{sample.total}</dd>
            </div>
          </dl>
          <button
            type="button"
            disabled={!!pending}
            className="biz-quiet mt-auto w-full justify-center"
            onClick={() => {
              setUrl(demoURL);
              setKey(demoKey);
              setBearer(false);
              setError("");
              importButton.current?.focus();
            }}
          >
            Use demo API <ArrowRight size={16} />
          </button>
          <p className="mt-3 text-center text-[13px] text-soft-dark">
            Fills in the sample URL and key for you.
          </p>
        </aside>
      </div>
      {preview && (
        <section
          className="biz-card mt-5 scroll-mt-5 overflow-hidden"
          aria-label="Imported data"
          ref={results}
        >
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
            <div className="min-w-0">
              <h2 role="status" className="flex items-center gap-2 text-lg text-teal-text">
                <CheckCircle2 size={19} />
                {preview.count.toLocaleString()} {preview.count === 1 ? "record" : "records"} imported
              </h2>
              <p className="mt-1 break-words text-sm text-soft-dark">
                {preview.host} · {new Date(preview.importedAt).toLocaleString()}
              </p>
            </div>
            <button
              type="button"
              className="biz-quiet"
              disabled={!!pending}
              onClick={() => void update("DELETE")}
            >
              <Trash2 size={15} /> Remove data
            </button>
          </div>
          {preview.rows.length > 0 && preview.columns.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="biz-preview w-full text-left text-sm">
                <caption className="px-5 pb-3 text-left text-xs text-soft-dark">
                  {preview.rows.length === preview.count
                    ? "All imported records"
                    : "Preview of the first " + preview.rows.length + " records"}
                </caption>
                <thead className="bg-track-dark">
                  <tr>
                    {preview.columns.map((col, i) => (
                      <th scope="col" key={i} className="first-letter:uppercase">
                        {col}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((row, index) => (
                    <tr key={index}>
                      {row.map((cell, i) => (
                        <td key={i}>
                          {preview.host === sample.name && preview.columns[i] === "status" ? (
                            <span className="biz-status" data-state={cell}>
                              {cell}
                            </span>
                          ) : (
                            cell
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="px-5 pb-4 text-soft-dark">The API returned no fields to display.</p>
          )}
        </section>
      )}
    </main>
  );
}
