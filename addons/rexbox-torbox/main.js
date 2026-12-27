// @ts-check
/// <reference path="../../types/rex-addons.d.ts" />
/**
 * RexBox TorBox – Phase 1: library browser + playback.
 * Lists playable video files from the user's TorBox account and resolves CDN links on open.
 *
 * Official references:
 * - Rex addons: https://github.com/debridmediamanager/rex-addons/blob/main/docs/writing-addons.md
 * - TorBox API: https://api-docs.torbox.app/
 */

const API_BASE = "https://api.torbox.app/v1/api";
const VIDEO_EXT = /\.(mkv|mp4|m4v|avi|mov|webm|ts|m2ts|mpg|mpeg)$/i;
const READY_STATES = new Set([
  "completed",
  "cached",
  "uploading", // often means fully downloaded and seeding
]);

/**
 * @param {string} apiKey
 * @param {string} path
 * @param {Record<string, string|number|boolean|undefined>} [query]
 */
async function torboxGet(apiKey, path, query = {}) {
  const url = new URL(`${API_BASE}${path}`);
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  const res = await fetch(url.toString(), {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: "application/json",
    },
  });
  if (res.status === 401 || res.status === 403) {
    throw new Error("TorBox API key is invalid or account is not allowed");
  }
  if (res.status === 429) {
    throw new Error("RETRY_AFTER 60: TorBox rate limit");
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`TorBox ${path} failed: ${res.status} ${text.slice(0, 200)}`);
  }
  const body = await res.json();
  if (body && body.success === false) {
    throw new Error(body.detail || body.error || "TorBox request failed");
  }
  return body;
}

/**
 * Paginate mylist until exhausted.
 * @param {string} apiKey
 * @param {number} pageSize
 * @param {boolean} onlyCompleted
 */
async function fetchAllTorrents(apiKey, pageSize, onlyCompleted) {
  /** @type {any[]} */
  const all = [];
  let offset = 0;
  const limit = Math.max(10, Math.min(1000, pageSize || 100));

  for (;;) {
    const body = await torboxGet(apiKey, "/torrents/mylist", {
      offset,
      limit,
      // bypass_cache: false by default – respect TorBox cache guidance
    });
    const list = Array.isArray(body?.data) ? body.data : body?.data ? [body.data] : [];
    if (list.length === 0) break;

    for (const t of list) {
      if (!t || t.id == null) continue;
      const state = String(t.download_state || t.downloadState || "").toLowerCase();
      if (onlyCompleted && state && !READY_STATES.has(state) && !(Number(t.progress) >= 1)) {
        continue;
      }
      all.push(t);
    }

    if (list.length < limit) break;
    offset += limit;
    // Safety cap for extremely large libraries
    if (offset > 20000) break;
  }
  return all;
}

/**
 * Build a stable Rex item id from torrent + file.
 * @param {number|string} torrentId
 * @param {number|string} fileId
 */
function itemId(torrentId, fileId) {
  return `tb-${torrentId}-${fileId}`;
}

/**
 * Sanitize a path segment for Rex (no leading slash, no empty/.. parts).
 * @param {string} name
 */
function safePathPart(name) {
  return String(name || "file")
    .replace(/[\/\\?%*:|"<>]/g, "_")
    .replace(/^\.+/, "")
    .trim() || "file";
}

/**
 * Guess a video extension for the path (Rex will re-probe).
 * @param {string} name
 */
function videoExt(name) {
  const m = String(name).match(VIDEO_EXT);
  return m ? m[0].toLowerCase() : ".mkv";
}

/**
 * Extract playable files from a torrent object.
 * TorBox returns files as an array of objects with id, name, size, etc.
 * @param {any} torrent
 */
function playableFiles(torrent) {
  const files = torrent.files;
  if (!Array.isArray(files)) return [];
  return files.filter((f) => f && f.id != null && VIDEO_EXT.test(String(f.name || f.short_name || "")));
}

export default {
  /**
   * @param {any} ctx
   */
  async items(ctx) {
    const apiKey = ctx.config?.api_key;
    if (!apiKey || !String(apiKey).trim()) {
      throw new Error("set TorBox API Key first");
    }
    const onlyCompleted = ctx.config?.only_completed !== false;
    const pageSize = Number(ctx.config?.page_size) || 100;

    const torrents = await fetchAllTorrents(String(apiKey).trim(), pageSize, onlyCompleted);
    /** @type {any[]} */
    const items = [];

    for (const t of torrents) {
      const torrentId = t.id;
      const torrentName = t.name || t.filename || `torrent-${torrentId}`;
      const files = playableFiles(t);

      for (const f of files) {
        const fileId = f.id;
        const fileName = f.name || f.short_name || `file-${fileId}`;
        const base = safePathPart(fileName.split(/[\/\\]/).pop() || fileName);
        const ext = videoExt(base);
        const pathName = base.toLowerCase().endsWith(ext) ? base : base + ext;

        items.push({
          id: itemId(torrentId, fileId),
          path: `torbox/${safePathPart(torrentName)}/${pathName}`,
          // Leave kind/ids for Phase 2 (TMDB). Phase 1 shows raw names.
          name: fileName,
          display: {
            title: fileName,
            // summary can be filled later with torrent name / size
          },
        });
      }
    }

    return items;
  },

  /**
   * Resolve a playable CDN URL for a library item.
   * @param {string} id
   * @param {any} ctx
   */
  async open(id, ctx) {
    const apiKey = ctx.config?.api_key;
    if (!apiKey || !String(apiKey).trim()) {
      throw new Error("set TorBox API Key first");
    }
    const m = String(id).match(/^tb-(\d+)-(\d+)$/);
    if (!m) throw new Error(`unknown id: ${id}`);
    const torrentId = m[1];
    const fileId = m[2];

    // Prefer a direct CDN URL (token in query). Permalink with redirect=true also works
    // but keeps the key in the URL that Rex will request; both expose the key to the
    // network path. We still never put the key in source or logs.
    const url = new URL(`${API_BASE}/torrents/requestdl`);
    url.searchParams.set("token", String(apiKey).trim());
    url.searchParams.set("torrent_id", torrentId);
    url.searchParams.set("file_id", fileId);
    // Do not set redirect=true here so we can return a clean CDN link if the API returns JSON.
    // Some clients prefer the final CDN host; TorBox docs allow both styles.

    const res = await fetch(url.toString(), {
      headers: { Accept: "application/json" },
      redirect: "follow",
    });

    if (res.status === 401 || res.status === 403) {
      throw new Error("TorBox API key is invalid or not allowed for download links");
    }
    if (res.status === 429) {
      throw new Error("RETRY_AFTER 60: TorBox rate limit on download link");
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`requestdl failed: ${res.status} ${text.slice(0, 200)}`);
    }

    const contentType = (res.headers.get("content-type") || "").toLowerCase();
    if (contentType.includes("application/json")) {
      const body = await res.json();
      if (body && body.success === false) {
        throw new Error(body.detail || body.error || "requestdl failed");
      }
      const link = typeof body?.data === "string" ? body.data : body?.data?.url || body?.data?.link;
      if (!link || typeof link !== "string") {
        throw new Error("requestdl returned no download URL");
      }
      return { url: link };
    }

    // If TorBox already redirected to the CDN, use the final URL.
    return { url: res.url };
  },
};
