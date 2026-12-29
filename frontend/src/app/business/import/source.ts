import { lookup } from "node:dns/promises";
import { get } from "node:https";
import { demoURL, demoName } from "../mango-market/config";
import ipaddr from "ipaddr.js";

export class ImportError extends Error {}

const maxBytes = 5 * 1024 * 1024;

export async function readSource(input: { url?: unknown; key?: unknown; bearer?: unknown }) {
  if (typeof input?.url !== "string" || input.url.length > 4096 || !URL.canParse(input.url))
    throw new ImportError("Enter the full API URL, starting with https://.");
  const url = new URL(input.url);
  const key = input.key ?? "";
  if (typeof key !== "string" || key.length > 4096 || /[^\x20-\x7e]/.test(key))
    throw new ImportError("Check the API key and try again.");

  const headers: Record<string, string> = { Accept: "application/json", "Accept-Encoding": "identity" };
  if (key) {
    if (input.bearer || /^Bearer /i.test(key))
      headers.Authorization = "Bearer " + key.replace(/^Bearer +/i, "");
    else headers["X-API-Key"] = key;
  }

  // Only the bundled sample can use HTTP on loopback. Always call the fixed URL.
  const demo = input.url === demoURL;
  const raw = demo ? await readDemo(headers) : await readPublic(url, headers);

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new ImportError("This URL didn’t return JSON. Use the data link from your API.");
  }
  if (!data || typeof data !== "object")
    throw new ImportError("Expected a list of records or a JSON object.");
  if (key && JSON.stringify(data).includes(JSON.stringify(key.replace(/^Bearer +/i, "")).slice(1, -1)))
    throw new ImportError("The API returned your key. For privacy, nothing was saved.");
  return { host: demo ? demoName : url.hostname, data, raw, importedAt: new Date().toISOString() };
}

async function readDemo(headers: Record<string, string>) {
  const response = await fetch(demoURL, {
    headers,
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
  if (response.status === 401)
    throw new ImportError("Check the Mango Market API key or choose Use demo API to fill it in.");
  if (!response.ok) throw new ImportError("Mango Market is unavailable. Please try again.");
  return response.text();
}

async function readPublic(url: URL, headers: Record<string, string>) {
  if (url.protocol !== "https:" || url.username || url.password || url.hash || url.port)
    throw new ImportError("Use a public HTTPS URL without a password, custom port or fragment.");
  // Pin the socket to a validated address. HTTPS retains the original Host and TLS name.
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const signal = AbortSignal.timeout(15000);
  const addresses = await Promise.race([
    lookup(hostname, { all: true, order: "ipv4first" }),
    new Promise<never>((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
    ),
  ]);
  if (!addresses.length || addresses.some(({ address }) => ipaddr.parse(address).range() !== "unicast"))
    throw new ImportError("Enter a public API URL. Local and private addresses aren’t supported.");

  return new Promise<string>((resolve, reject) => {
    const request = get(
      url,
      {
        signal,
        headers,
        agent: false,
        family: addresses[0].family,
        lookup: (_host, _options, done) => done(null, addresses[0].address, addresses[0].family),
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (status !== 200) {
          response.destroy();
          if (status === 401 || status === 403)
            return reject(new ImportError("Access denied. Check your API key and its permissions."));
          if (status >= 300 && status < 400)
            return reject(new ImportError("This URL redirects. Paste the final API URL instead."));
          return reject(new ImportError("The API returned " + status + ". Check the URL and try again."));
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        response.on("error", reject);
        response.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > maxBytes) {
            reject(new ImportError("The response is over 5 MB. Try a smaller set of records."));
            response.destroy();
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      },
    );
    request.on("error", reject);
  });
}
