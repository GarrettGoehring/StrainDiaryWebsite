// Strain Diary website proxy (Cloudflare Worker).
//
// Keeps the CloudKit API token secret and only ever returns three things:
//   ?id=<account id>      a published review page   (record reviewPage-<id>)
//   ?review=<strain id>   one strain's live review   (record review-<id>)
//   ?photo=<strain id>    the matching Global post’s JPEG, if public
// Nothing else in the public database (profiles, emails, posts, messages)
// can be reached through it.
//
// Setup: Workers & Pages → your Worker → Edit code → paste this file →
// Deploy. The secret CK_API_TOKEN (Settings → Variables and Secrets) holds
// the CloudKit token.

const CK = "https://api.apple-cloudkit.com/database/1/iCloud.Gary.Strain-Diary-optimized/production/public/records";
const SITE = "https://straindiary.com";
const UUID = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;

// Short-lived memory cache, so repeat visits (or someone hammering one link)
// don't reach CloudKit. Kept in the Worker's memory rather than the Cache
// API, which does nothing on a workers.dev address. Each Cloudflare
// location keeps its own copy, and it empties whenever the Worker restarts.
const CACHE_SECONDS = 60;
const CACHE_MAX = 500;
const memo = new Map();   // key -> { at, body }

function cached(key) {
  const hit = memo.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_SECONDS * 1000) { memo.delete(key); return null; }
  return hit;
}

function remember(key, body) {
  if (memo.size >= CACHE_MAX) memo.delete(memo.keys().next().value);   // drop the oldest
  memo.set(key, { at: Date.now(), body });
}

class CloudKitError extends Error {
  constructor(code, reason) { super(code); this.code = code; this.reason = reason || ""; }
}

export default {
  async fetch(request, env) {
    const cors = { "Access-Control-Allow-Origin": SITE, "Vary": "Origin" };
    if (request.method === "OPTIONS") return new Response(null, { headers: { ...cors, "Access-Control-Allow-Methods": "GET" } });
    if (request.method !== "GET") return reply({ error: "method" }, 405, cors);

    // Ids are UUIDs; anything else is refused before touching CloudKit.
    const params = new URL(request.url).searchParams;
    const pageID = (params.get("id") || "").trim();
    const photoID = (params.get("photo") || "").trim();
    const reviewID = (params.get("review") || "").trim();
    const kind = photoID ? "photo" : reviewID ? "review" : "page";
    const id = photoID || reviewID || pageID;
    if (!UUID.test(id)) return reply({ error: "bad id" }, 400, cors);
    if (!env.CK_API_TOKEN) return reply({ error: "CK_API_TOKEN secret is not set" }, 500, cors);

    const key = kind + ":" + id.toUpperCase();
    const hit = cached(key);
    if (hit) return reply(hit.body, 200, { ...cors, "Cache-Control": "public, max-age=60", "X-Cache": "HIT" });

    const ck = (path, body) => fetch(`${CK}/${path}?ckAPIToken=${encodeURIComponent(env.CK_API_TOKEN)}`, {
      method: "POST",
      headers: { "Origin": SITE },
      body: JSON.stringify(body),
    }).then(r => r.json());

    // One record by name; null when it doesn't exist.
    async function lookup(recordName) {
      const look = await ck("lookup", { records: [{ recordName }] });
      // Token / origin problems come back as a top-level error, not a record.
      if (!look.records) throw new CloudKitError(look.serverErrorCode || "unknown", look.reason);
      const rec = look.records[0];
      if (!rec || rec.serverErrorCode === "NOT_FOUND") return null;
      if (rec.serverErrorCode) throw new CloudKitError(rec.serverErrorCode, rec.reason);
      return rec;
    }

    // Anti-squatting: a record only counts if the iCloud user who created it
    // also created this account's profile. Otherwise someone could create
    // "reviewPage-<your id>" or "review-<your strain>" first and own it.
    async function ownedBy(rec, accountID) {
      if (kind !== "photo" && env.SKIP_OWNER_CHECK === "1") return true;
      if (!UUID.test(accountID || "")) return false;
      const prof = await ck("query", {
        query: { recordType: "UserProfile", filterBy: [{ fieldName: "userRecordID", comparator: "EQUALS", fieldValue: { value: accountID } }] },
        desiredKeys: ["userRecordID"],
        resultsLimit: 5,
      });
      const owners = (prof.records || []).map(r => r.created && r.created.userRecordName).filter(Boolean);
      const creator = rec.created && rec.created.userRecordName;
      return !!creator && owners.includes(creator);
    }

    function field(rec, name) {
      return rec && rec.fields && rec.fields[name] && rec.fields[name].value;
    }

    try {
      if (kind === "photo") {
        const absent = () => new Response(null, {status: 404, headers: {...cors, "Cache-Control":"private, max-age=60"}});
        const review = await lookup("review-" + id);
        if (field(review, "configKey") !== "review") return absent();
        const live = JSON.parse(field(review, "homeURL") || "{}");
        if (live.gone || !live.c || !UUID.test(live.o) || !await ownedBy(review, live.o)) return absent();

        // Only a published review AND a Global post by the same creator qualify.
        const post = await lookup("PublicStrain_" + id + "_" + live.o);
        if (post?.recordType !== "PublicStrain" || field(post, "isPublic") !== 1 ||
            field(post, "strainID") !== id || field(post, "ownerRecordID") !== live.o ||
            !review.created?.userRecordName || post.created?.userRecordName !== review.created.userRecordName) return absent();
        const asset = post.fields?.photo;
        if (!["ASSETID", "ASSET"].includes(asset?.type) || !asset.value?.downloadURL) return absent();
        const url = new URL(asset.value.downloadURL.replaceAll("${f}", "photo.jpg"));
        if (url.protocol !== "https:" || !url.hostname.endsWith(".icloud-content.com") ||
            url.username || url.password || url.port) return absent();
        const file = await fetch(url, {redirect:"error"});
        const size = Number(file.headers.get("content-length") || asset.value.size);
        if (!file.ok || !(size > 0 && size <= 8 * 1024 * 1024)) return absent();
        const image = cleanJPEG(new Uint8Array(await file.arrayBuffer()));
        if (!image) return absent();
        return new Response(image, {headers: {...cors, "Content-Type":"image/jpeg",
          "X-Content-Type-Options":"nosniff", "Cache-Control":"private, max-age=60"}});
      }
      let body;
      if (kind === "page") {
        const rec = await lookup("reviewPage-" + id);
        const raw = field(rec, "homeURL");
        if (!rec) body = { page: null, why: "no page record" };
        else if (!raw || field(rec, "configKey") !== "reviewPage") body = { page: null, why: "record is not a review page" };
        else if (!(await ownedBy(rec, id))) body = { page: null, unverified: true };
        else {
          const page = JSON.parse(raw);
          // Pass through only the page fields the site renders.
          // p = profile photo (base64 JPEG). Only passed on if it really is
          // plain base64 of a sane size, so nothing else can ride along.
          const photo = typeof page.p === "string" && page.p.length < 60000 && /^[A-Za-z0-9+/=]+$/.test(page.p) ? page.p : undefined;
          body = { page: { h: page.h, n: page.n, u: page.u, p: photo, tabs: page.tabs, s: page.s, g: page.g, d: page.d } };
        }
      } else {
        const rec = await lookup("review-" + id);
        const raw = field(rec, "homeURL");
        if (!rec) body = { missing: true };
        else if (!raw || field(rec, "configKey") !== "review") body = { missing: true };
        else {
          const live = JSON.parse(raw);
          if (!(await ownedBy(rec, live.o))) body = { missing: true, unverified: true };
          else if (live.gone) body = { gone: true };
          else if (typeof live.c === "string" && /^[A-Za-z0-9_-]+$/.test(live.c)) {
            body = { code: live.c, u: live.u };
            // Likes and comments on the post (Global posts only carry
            // comments; the app decides that). Checked field by field so
            // only plain names, text and times get through.
            if (Number.isInteger(live.l) && live.l > 0 && live.l < 1000000) body = { ...body, l: live.l };
            if (Array.isArray(live.cm)) {
              const cm = live.cm.slice(-30)
                .filter(c => c && typeof c.a === "string" && typeof c.x === "string" && typeof c.t === "number")
                .map(c => ({ a: c.a.slice(0, 60), x: c.x.slice(0, 500), t: c.t }));
              if (cm.length) body = { ...body, cm };
            }
          }
          else body = { missing: true };
        }
      }
      remember(key, body);
      return reply(body, 200, { ...cors, "Cache-Control": "public, max-age=60", "X-Cache": "MISS" });
    } catch (e) {
      // Errors aren't cached, so the next visit tries again.
      if (e instanceof CloudKitError) return reply({ error: "cloudkit", code: e.code, reason: e.reason }, 502, cors);
      return reply({ error: "upstream" }, 502, cors);
    }
  },
};

function reply(obj, status, headers) {
  return new Response(JSON.stringify(obj), { status, headers: { ...headers, "Content-Type": "application/json" } });
}

// Drop EXIF (including GPS), comments and embedded thumbnails before serving.
function cleanJPEG(bytes) {
  if (bytes[0] !== 255 || bytes[1] !== 216) return null;
  let read = 2, write = 2;
  while (read + 4 <= bytes.length && bytes[read] === 255) {
    const marker = bytes[read + 1];
    if (marker === 218) {
      bytes.copyWithin(write, read);
      return bytes.subarray(0, write + bytes.length - read);
    }
    const len = bytes[read + 2] * 256 + bytes[read + 3];
    if (len < 2 || read + 2 + len > bytes.length) return null;
    if ((marker < 225 || marker > 239) && marker !== 254) {
      bytes.copyWithin(write, read, read + len + 2);
      write += len + 2;
    }
    read += len + 2;
  }
  return null;
}
