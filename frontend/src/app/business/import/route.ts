import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { demoName } from "../mango-market/config";
import { ImportError, readSource } from "./source";

const directory = path.resolve(process.cwd(), "../data/uploads/business");
const cookie = "rf-business-import";
const options = { path: "/business", httpOnly: true, sameSite: "strict" as const };
const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

function snapshotId(request: NextRequest) {
  const id = request.cookies.get(cookie)?.value;
  return id && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id) ? id : null;
}
const file = (id: string) => path.join(directory, id + ".json");

type Snapshot = Omit<Awaited<ReturnType<typeof readSource>>, "raw">;
function preview({ host, importedAt, data }: Snapshot) {
  const inner = "data" in data && data.data && typeof data.data === "object" ? data.data : data;
  const rows: unknown[] = Array.isArray(inner)
    ? inner
    : (Object.values(inner).find(Array.isArray) ?? [inner]);
  const sample = rows
    .slice(0, host === demoName ? rows.length : 5)
    .map(
      (row): Record<string, unknown> =>
        row && typeof row === "object" && !Array.isArray(row)
          ? (row as Record<string, unknown>)
          : { value: row },
    );
  const columns = [...new Set(sample.flatMap((row) => Object.keys(row).slice(0, 5)))].slice(0, 5);
  return {
    host,
    importedAt,
    count: rows.length,
    columns: columns.map((c) => c.slice(0, 80)),
    rows: sample.map((row) =>
      columns.map((col) => {
        if (!Object.hasOwn(row, col) || row[col] == null) return "—";
        const value = row[col];
        return (typeof value === "object" ? JSON.stringify(value) : String(value)).slice(0, 140);
      }),
    ),
  };
}

export async function GET(request: NextRequest) {
  const id = snapshotId(request);
  if (!id) return reply(null);
  try {
    return reply(preview(JSON.parse(await readFile(file(id), "utf8"))));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return reply(null);
    return reply({ error: "Couldn’t open your previous import." }, 500);
  }
}

export async function POST(request: NextRequest) {
  if (
    request.headers.get("content-type")?.split(";")[0] !== "application/json" ||
    Number(request.headers.get("content-length")) > 24000
  )
    return reply({ error: "Invalid import request." }, 400);
  let snapshot: Awaited<ReturnType<typeof readSource>>;
  try {
    snapshot = await readSource(await request.json());
  } catch (e) {
    if (e instanceof ImportError) return reply({ error: e.message }, 400);
    return reply({ error: "Couldn’t reach this API. Check the address and try again." }, 502);
  }

  const id = snapshotId(request) ?? randomUUID();
  const temp = file(randomUUID()) + ".tmp";
  try {
    const response = reply(preview(snapshot));
    await mkdir(directory, { recursive: true, mode: 0o700 });
    // Keep the original response intact, including numeric IDs beyond JS integer precision.
    const { host, importedAt, raw } = snapshot;
    const saved =
      '{"host":' +
      JSON.stringify(host) +
      ',"importedAt":' +
      JSON.stringify(importedAt) +
      ',"data":' +
      raw +
      "}";
    await writeFile(temp, saved, { mode: 0o600, flag: "wx" });
    await rename(temp, file(id));
    response.cookies.set(cookie, id, {
      ...options,
      secure: request.nextUrl.protocol === "https:",
      maxAge: 60 * 60 * 24 * 30,
    });
    return response;
  } catch {
    await rm(temp, { force: true }).catch(() => {});
    return reply({ error: "Couldn’t save this import. Try again." }, 500);
  }
}

export async function DELETE(request: NextRequest) {
  const id = snapshotId(request);
  if (id) await rm(file(id), { force: true });
  const response = reply(null);
  response.cookies.set(cookie, "", { ...options, maxAge: 0 });
  return response;
}
