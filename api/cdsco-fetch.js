import crypto from "node:crypto";

const ALLOWED_HOSTS = new Set(["www.cdsco.gov.in", "cdsco.gov.in"]);
const MAX_REDIRECTS = 5;
const MAX_BODY_BYTES = 4_400_000; // Stay under Vercel's 4.5 MB serverless response cap
const FETCH_TIMEOUT_MS = 9_000;

function validateCdscoUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid target URL");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Only https URLs are allowed");
  }
  if (!ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(`Unapproved host: ${parsed.hostname}`);
  }
  return parsed.toString();
}

function isAuthorized(req, expectedSecret) {
  const provided =
    req.headers["x-relay-secret"] ||
    (typeof req.headers.authorization === "string" &&
    req.headers.authorization.startsWith("Bearer ")
      ? req.headers.authorization.slice(7)
      : "");

  if (typeof provided !== "string" || !provided) {
    return false;
  }
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expectedSecret, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const secret = process.env.CDSCO_RELAY_SECRET || "";
  if (!secret) {
    return res.status(503).json({ error: "CDSCO_RELAY_SECRET not configured" });
  }
  if (!isAuthorized(req, secret)) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const rawTarget = Array.isArray(req.query.url) ? req.query.url[0] : req.query.url;
  if (!rawTarget || typeof rawTarget !== "string") {
    return res.status(400).json({ error: "Missing url query parameter" });
  }

  let currentUrl;
  try {
    currentUrl = validateCdscoUrl(rawTarget);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  try {
    let response;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      response = await fetch(currentUrl, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: {
          "User-Agent": "MedVerify-RegulatoryMonitor/2.1",
          Accept: "text/html,application/xhtml+xml,application/pdf,*/*;q=0.8",
        },
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location) {
          return res.status(502).json({ error: "Redirect without Location header" });
        }
        currentUrl = validateCdscoUrl(new URL(location, currentUrl).toString());
        continue;
      }
      break;
    }

    if (response.status >= 300 && response.status < 400) {
      return res.status(502).json({ error: "Too many redirects" });
    }
    if (!response.ok) {
      return res.status(response.status).json({
        error: `Upstream CDSCO returned HTTP ${response.status}`,
      });
    }

    const contentLengthHeader = response.headers.get("content-length");
    if (contentLengthHeader !== null) {
      const contentLength = Number(contentLengthHeader);
      if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
        await response.body?.cancel?.().catch(() => {});
        return res.status(413).json({ error: "Upstream response exceeds relay limit" });
      }
    }

    let buffer;
    if (response.body && typeof response.body.getReader === "function") {
      const reader = response.body.getReader();
      const chunks = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_BODY_BYTES) {
          await reader.cancel().catch(() => {});
          return res.status(413).json({ error: "Upstream response exceeds relay limit" });
        }
        chunks.push(value);
      }
      buffer = Buffer.concat(chunks, total);
    } else {
      buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length > MAX_BODY_BYTES) {
        return res.status(413).json({ error: "Upstream response exceeds relay limit" });
      }
    }

    const contentType = response.headers.get("content-type") || "application/octet-stream";
    res.setHeader("Content-Type", contentType);
    res.setHeader("X-Final-Url", currentUrl);
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).send(buffer);
  } catch (err) {
    return res.status(502).json({ error: `CDSCO fetch failed: ${err.message}` });
  }
}
