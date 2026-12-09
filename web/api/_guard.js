// Checks shared by the server function: POST only, our own pages only, and a per-visitor request limit.
// Adapted from the Georgian Legal Search project. Questions and data are never logged or stored.

function allowedHosts() {
  // Vercel sets these to the deployment's own hostnames, so preview deployments can call their own function.
  return ["localhost", "127.0.0.1", process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL].filter(Boolean);
}

function allowedOrigin(origin) {
  try { return allowedHosts().includes(new URL(origin).hostname); } catch { return false; }
}

// `count` requests per visitor IP per `windowMs`, per function instance (best effort; the hard spending cap is
// the API key's workspace limit and prepaid credit with auto-reload off).
export function limiter(count, windowMs = 10 * 60 * 1000) {
  const seen = new Map();
  return (ip) => {
    const now = Date.now();
    const recent = (seen.get(ip) || []).filter((t) => now - t < windowMs);
    recent.push(now);
    seen.set(ip, recent);
    if (seen.size > 5000) seen.clear();
    return recent.length > count;
  };
}

// Returns true when the request may go on; otherwise it has already answered with an error.
export function guard(req, res, isLimited) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") { res.status(405).json({ error: "POST only" }); return false; }
  if (!allowedOrigin(req.headers.origin || "")) { res.status(403).json({ error: "forbidden" }); return false; }
  const ip = String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "").split(",")[0].trim();
  if (isLimited(ip)) { res.status(429).json({ error: "too many requests" }); return false; }
  return true;
}
