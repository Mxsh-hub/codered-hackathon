"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

const PAGE_SIZE = 15;
const button = "inline-flex h-8 items-center gap-1 rounded-lg border border-rule-dark bg-panel-dark px-2.5 font-medium enabled:hover:border-forest enabled:hover:bg-mint/50 disabled:opacity-45";

interface DirectoryProps<T> {
  label: string;
  columns: string[];
  rows: T[];
  children: (row: T) => ReactNode;
}

export function DirectoryTable<T>({ label, columns, rows, children }: DirectoryProps<T>) {
  const top = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  // Live updates can remove the last page while it is being read.
  if (page > pages) setPage(pages);
  const start = (page - 1) * PAGE_SIZE;
  const end = Math.min(rows.length, start + PAGE_SIZE);

  function go(next: number) {
    setPage(next);
    top.current?.scrollIntoView({ block: "start" });
  }

  return (
    <>
      <div ref={top} className="scroll-mt-2 overflow-x-auto">
        <table aria-label={label} className="w-full border-collapse text-left text-[13px] leading-5 tabular-nums [&_tr>*+*]:border-l [&_tr>*+*]:border-rule-dark/65">
          <thead className="border-b border-rule-dark bg-track-dark text-xs text-surface">
            <tr>
              {columns.map(column => (
                <th key={column} scope="col" className="px-4 py-3 font-semibold whitespace-nowrap last:text-right">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-rule-dark [&_td]:whitespace-nowrap">
            {rows.length ? rows.slice(start, end).map(children) : (
              <tr><td colSpan={columns.length} className="px-4 py-10 text-center text-soft-dark">
                No {label.toLowerCase()} match the current filters.
              </td></tr>
            )}
          </tbody>
        </table>
      </div>
      <nav aria-label={label + " pagination"} className="flex flex-wrap items-center justify-between gap-3 border-t border-rule-dark bg-track-dark/50 px-4 py-3 text-xs tabular-nums">
        <span className="text-soft-dark">
          {rows.length ? `${start + 1}–${end} of ${rows.length}` : "0"} {label.toLowerCase()}
        </span>
        <div className="flex items-center gap-3">
          <button className={button} type="button" disabled={page <= 1} onClick={() => go(page - 1)}>
            <ChevronLeft size={14}/> Previous
          </button>
          <span>Page <b>{page}</b> of {pages}</span>
          <button className={button} type="button" disabled={page >= pages} onClick={() => go(page + 1)}>
            Next <ChevronRight size={14}/>
          </button>
        </div>
      </nav>
    </>
  );
}
