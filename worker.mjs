const STARTER_LINKS = {
  bio: {
    url: "https://bio.link/johntpierson",
    label: "Bio",
  },
  tesla: {
    url: "https://www.tesla.com/referral/john269537",
    label: "Tesla referral",
  },
  starlink: {
    url: "https://starlink.com/?referral=RC-DF-17014955-90312-93&app_source=share",
    label: "Starlink Referral",
  },
  github: {
    url: "https://github.com/johnpierson",
    label: "GitHub",
  },
  linkedin: {
    url: "https://www.linkedin.com/in/johntpierson/",
    label: "LinkedIn",
  },
};

const RESERVED_SLUGS = new Set([
  "admin", "api", "index", "404", "styles", "app", "assets", "links",
  "public", "static", "favicon", "robots", "sitemap", "cdn-cgi", "well-known", "login", "logout",
]);
const MAX_URL_LENGTH = 2048;
const ADMIN_ORIGIN = "https://jtp.fyi";
const STATE_CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const SECURITY_HEADERS = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

function withSecurityHeaders(response) {
  const out = new Response(response.body, response);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) out.headers.set(name, value);
  return out;
}

export default {
  async fetch(request, env) {
    try {
      return withSecurityHeaders(await route(request, env));
    } catch (error) {
      console.error("Unhandled error", error);
      return withSecurityHeaders(json({ error: "Internal server error." }, 500));
    }
  },
};

function isAdminPath(pathname) {
  const p = pathname.toLowerCase();
  return p === "/admin" || p === "/admin/" || p === "/admin.html" || p === "/admin.js" || p.startsWith("/api/admin/");
}

async function route(request, env) {
  const url = new URL(request.url);

  if (isAdminPath(url.pathname)) {
    const denied = await requireAdmin(request, env);
    if (denied) return denied;
  }

  const p = url.pathname.toLowerCase();
  if (p === "/admin" || p === "/admin/") return env.ASSETS.fetch(new Request(new URL("/admin", url), request));
  if (url.pathname === "/api/links") return handlePublicLinks(env);
  if (p.startsWith("/api/admin/")) return handleAdminLinks(request, env, url);
  const slug = url.pathname.replace(/^\/+|\/+$/g, "").toLowerCase();

  // With run_worker_first, static files reach the Worker too, so hand asset
  // paths (nested paths or file names with an extension) to the asset service.
  if (!slug || slug.includes("/") || /\.[a-z0-9]+$/i.test(slug)) {
    return env.ASSETS.fetch(request);
  }

  // KV becomes the source of truth once the admin interface is added. Starter
  // links stay available while the namespace is being populated.
  const savedLink = env.SHORTLINKS
    ? await env.SHORTLINKS.get(slug, { type: "json" })
    : null;
  const link = savedLink?.deleted ? null : savedLink ?? STARTER_LINKS[slug];

  if (link?.url) {
    return Response.redirect(link.url, 302);
  }

  const notFound = await env.ASSETS.fetch(new Request(new URL("/404.html", url), { method: "GET" }));
  return new Response(notFound.body, { status: 404, headers: { "Content-Type": "text/html; charset=UTF-8" } });
}

// --- Cloudflare Access authentication -------------------------------------

let certCache = { domain: null, keys: null, expires: 0 };

async function getAccessKeys(teamDomain, forceRefresh = false) {
  if (!forceRefresh && certCache.keys && certCache.domain === teamDomain && Date.now() < certCache.expires) return certCache.keys;
  const response = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!response.ok) throw new Error(`Access certs fetch failed: ${response.status}`);
  const { keys } = await response.json();
  certCache = { domain: teamDomain, keys: Array.isArray(keys) ? keys : [], expires: Date.now() + 60 * 60 * 1000 };
  return certCache.keys;
}

function decodeBase64Url(value) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(base64);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

function decodeJson(part) {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(part)));
}

async function verifyAccessJwt(token, env) {
  const teamDomain = String(env.ACCESS_TEAM_DOMAIN || "").trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const expectedAud = String(env.ACCESS_AUD || "").trim();
  if (!teamDomain || !expectedAud) return null;

  const parts = token.split(".");
  if (parts.length !== 3) return null;
  let header, payload;
  try {
    header = decodeJson(parts[0]);
    payload = decodeJson(parts[1]);
  } catch {
    return null;
  }
  if (header?.alg !== "RS256" || typeof header.kid !== "string") return null;

  let keys = await getAccessKeys(teamDomain);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    keys = await getAccessKeys(teamDomain, true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) return null;

  const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, decodeBase64Url(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!valid) return null;

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp <= now) return null;
  if (typeof payload.nbf === "number" && payload.nbf > now + 60) return null;
  if (payload.iss !== `https://${teamDomain}`) return null;
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.includes(expectedAud)) return null;

  const allowedEmails = String(env.ADMIN_EMAILS || "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (allowedEmails.length && !allowedEmails.includes(String(payload.email || "").toLowerCase())) return null;
  return payload;
}

async function requireAdmin(request, env) {
  const token = request.headers.get("Cf-Access-Jwt-Assertion") || "";
  let identity = null;
  if (token) {
    try { identity = await verifyAccessJwt(token, env); } catch (error) { console.error("Access JWT verification error", error); }
  }
  if (!identity) return json({ error: "Authentication required." }, 401);
  if (STATE_CHANGING.has(request.method) && request.headers.get("Origin") !== ADMIN_ORIGIN) {
    return json({ error: "Cross-origin request rejected." }, 403);
  }
  return null;
}

// --- Link API -------------------------------------------------------------

async function handlePublicLinks(env) {
  if (!env.SHORTLINKS) return json(Object.entries(STARTER_LINKS).map(([slug, link]) => ({ slug, ...link })));
  return json(await listLinks(env));
}

async function handleAdminLinks(request, env, url) {
  if (!env.SHORTLINKS) return json({ error: "The SHORTLINKS KV binding is not configured." }, 500);
  if (url.pathname === "/api/admin/links") {
    if (request.method === "GET") return json(await listLinks(env));
    if (request.method === "POST") return saveLink(request, env);
    return new Response(null, { status: 405, headers: { Allow: "GET, POST" } });
  }
  const match = url.pathname.match(/^\/api\/admin\/links\/([a-z0-9_-]+)$/i);
  if (!match) return json({ error: "Not found." }, 404);
  if (request.method === "PUT") return saveLink(request, env, match[1].toLowerCase());
  if (request.method === "DELETE") return deleteLink(match[1].toLowerCase(), env);
  return new Response(null, { status: 405, headers: { Allow: "PUT, DELETE" } });
}

async function listLinks(env) {
  const { keys } = await env.SHORTLINKS.list({ limit: 1000 });
  const storedLinks = await Promise.all(keys.map(async ({ name }) => ({ slug: name, link: await env.SHORTLINKS.get(name, { type: "json" }) })));
  const links = new Map(storedLinks.map(({ slug, link }) => [slug, link?.deleted ? null : link?.url ? { slug, ...link } : null]));
  for (const [slug, link] of Object.entries(STARTER_LINKS)) if (!links.has(slug)) links.set(slug, { slug, ...link });
  return [...links.values()].filter(Boolean).sort((left, right) => left.slug.localeCompare(right.slug));
}

async function slugExists(slug, env) {
  const existing = await env.SHORTLINKS.get(slug, { type: "json" });
  if (existing?.deleted) return false;
  return Boolean(existing?.url) || Object.hasOwn(STARTER_LINKS, slug);
}

async function saveLink(request, env, fixedSlug) {
  let body;
  try { body = await request.json(); } catch { return json({ error: "Send a JSON link payload." }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Send a JSON link payload." }, 400);
  if ((!fixedSlug && body.slug !== undefined && typeof body.slug !== "string") || (body.label !== undefined && typeof body.label !== "string") || (body.url !== undefined && typeof body.url !== "string")) {
    return json({ error: "slug, label, and url must be strings." }, 400);
  }
  const slug = fixedSlug ?? String(body.slug || "").trim().toLowerCase();
  const label = String(body.label || "").trim();
  const destination = String(body.url || "").trim();
  if (!/^[a-z0-9_-]{1,80}$/.test(slug)) return json({ error: "Use letters, numbers, hyphens, or underscores for the path." }, 400);
  if (RESERVED_SLUGS.has(slug)) return json({ error: `jtp.fyi/${slug} is reserved.` }, 400);
  if (!label || label.length > 120) return json({ error: "Add a label of 120 characters or fewer." }, 400);
  if (destination.length > MAX_URL_LENGTH) return json({ error: `Destination URLs must be ${MAX_URL_LENGTH} characters or fewer.` }, 400);
  let url;
  try { url = new URL(destination); } catch { return json({ error: "Enter a complete destination URL." }, 400); }
  if (url.protocol !== "http:" && url.protocol !== "https:") return json({ error: "Only HTTP and HTTPS destinations are allowed." }, 400);
  if (url.href.length > MAX_URL_LENGTH) return json({ error: `Destination URLs must be ${MAX_URL_LENGTH} characters or fewer.` }, 400);
  if (!fixedSlug && await slugExists(slug, env)) return json({ error: `jtp.fyi/${slug} already exists. Edit it instead.` }, 409);
  await env.SHORTLINKS.put(slug, JSON.stringify({ url: url.href, label }));
  return json({ slug, url: url.href, label }, 201);
}

async function deleteLink(slug, env) {
  const existing = await env.SHORTLINKS.get(slug, { type: "json" });
  if ((!existing?.url && !Object.hasOwn(STARTER_LINKS, slug)) || existing?.deleted) return json({ error: `jtp.fyi/${slug} does not exist.` }, 404);
  await env.SHORTLINKS.put(slug, JSON.stringify({ deleted: true }));
  return new Response(null, { status: 204 });
}

function json(body, status = 200) { return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=UTF-8" } }); }
