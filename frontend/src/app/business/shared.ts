import { requestJson } from "@/services/api/client";
export const field =
  "mt-1.5 block w-full min-w-0 rounded-lg border border-rule-dark bg-track-dark px-3 py-2.5 text-[15px] font-normal text-surface";
export const primary =
  "flex w-full items-center justify-center gap-2 rounded-lg bg-forest px-4 py-3 font-bold text-white hover:bg-[#443837] disabled:cursor-not-allowed disabled:opacity-50";
export const panel = "min-w-0 rounded-xl border border-rule-dark bg-panel-dark p-4 sm:p-5";
export const caption = "text-xs font-semibold uppercase tracking-widest text-soft-dark";

export interface Profile {
  name: string;
  category: string;
  destination: string;
}
export interface Business extends Profile {
  id: string;
  session_id: string;
  orders: number[];
}

export const profileKey = "rapidflow.business";
export const categories = ["Grocery", "Convenience", "Supermarket", "Online retail"];
export const connectStore = (id: string, setup?: Profile, signal?: AbortSignal) =>
  requestJson<Business>("/api/v1/businesses/" + encodeURIComponent(id) + "/connect", {
    method: "POST",
    body: setup,
    signal,
  });
