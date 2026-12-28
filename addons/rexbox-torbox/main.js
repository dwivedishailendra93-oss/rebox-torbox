// RexBox for rex: your TorBox library, straight from the TorBox API.
//
// Phase 1 is the library only. It lists the video files of the torrents in a
// TorBox account as rex titles, and asks TorBox for a play link when rex opens
// one. There is no TMDB, no search, no discovery and no AIOStreams here.
//
// Two things rex-addons does for us, so this file does not:
//   - It probes every title we send without media_info, through open(), and
//     remembers the probe by the title's id. So a sync lists the library at
//     once, and the titles appear as they are probed.
//   - It serves the bytes: open() hands rex a link on TorBox's CDN, and rex
//     reads the file from there, seeking included.

const API = "https://api.torbox.app";
const PAGE = 1000; // TorBox's own maximum for one list request
const MAX_PAGES = 50;

// The video extensions rex accepts (rex docs/feed-api.md, "Only video, or a track").
const VIDEO =
  /\.(?:3g2|3gp|asf|avc|avi|avs|bivx|divx|dv|dvr-ms|evo|fli|flv|m2t|m2ts|m2v|m4v|mkv|mk3d|mov|mp4|mpeg|mpg|mts|nsv|nuv|ogm|ogv|pva|qt|rm|rmvb|svq3|tp|ts|ty|vdr|vob|vp3|webm|wmv|wtv|xvid)$/i;

// Files beside the feature that are not the feature. rex drops samples by
// itself; trailers and teasers it would keep as films of their own.
// These words are release tags wherever they sit: a creditless opening is
// never the episode, and a trailer file says so.
const EXTRA_ANY = /(?:^|[^a-z0-9])(?:ncop|nced|creditless|tlr)(?:[^a-z0-9]|$)/i;
// These only count at the end of the name. A film called The Interview is a
// film; a file called ...-interview is a clip beside it.
const EXTRA_END =
  /(?:^|[ ._-])(?:sample|trailer|trailers|teaser|teasers|featurette|featurettes|interview|deleted[ ._-]?scenes?|behind[ ._-]?the[ ._-]?scenes|bloopers?|outtakes?)$/i;

// Where a release says which episode it is. Longest form first: S01E02, S01 E02,
// S01E02E03, 1x02, Season 1 Episode 2, then the bare E01 Running Man uses.
const PATTERNS = [
  /(?:^|[^a-z0-9])s(\d{1,3})[ ._-]*e(\d{1,4})(?:[ ._-]*-?e(\d{1,4}))?(?![0-9])/i,
  /(?:^|[^a-z0-9])(\d{1,2})x(\d{2,3})(?![0-9])/i,
  /(?:^|[^a-z0-9])season[ ._-]*(\d{1,3})[ ._-]*(?:episode|ep)[ ._-]*(\d{1,4})/i,
  /(?:^|[^a-z0-9])e(?:p)?[ ._-]*(\d{1,4})(?![0-9a-z])/i,
];

// Where a release name stops being a title and starts being a description.
const JUNK =
  /(?:^|[ ._\-[(])(?:2160p|1080p|720p|576p|480p|4k|uhd|hdr10\+?|hdr|dolby[ ._-]?vision|sdr|blu[ ._-]?ray|bdrip|brrip|bdremux|remux|web[ ._-]?dl|webrip|webdl|hdtv|pdtv|dvdrip|dvd|hdrip|camrip|hdcam|x26[45]|h[ .]?26[45]|hevc|avc|10[ ._-]?bit|8[ ._-]?bit|aac\d?|ac3|eac3|ddp\d?|dts(?:[ ._-]?hd)?|truehd|atmos|flac|opus|proper|repack|extended|uncut|unrated|remastered|dual[ ._-]?audio|multi|esubs?|subs?|dubbed)\b/i;

// Tags that still hang on the end after that, as "... Black Clover 001 (BD".
const TAIL = /(?:^|[\s\-(])(?:bd|bdremux|web|webdl|hdr|dv|sdr|remux|proper|repack|nf|amzn|dsnp|atvp|hmax|max|ita|eng|hin|vostfr|multi)$/i;

// A number a season pack numbers its episodes with, as "Black Clover 001".
const TRAILING_NUMBER = /(?:^|[ ._\-(])(\d{1,4})\s*$/;

// Files that sit inside a release but are not it: a disc's own structure, a
// readme someone shipped as a video, a bare number.
const NOT_A_FEATURE =
  /(?:^|[\\/])(?:bdmv|certificate|video_ts|audio_ts)[\\/]|(?:^|[\\/])(?:readme|index|movieobject|bdmv|vts_\d+|video_ts)\.\w+$|^\d{3,6}\.\w+$/i;

function text(value) {
  return typeof value === "string" ? value : "";
}

// Everything before the release tags: "The.Odyssey.2026.2160p..." -> "The.Odyssey.2026".
function beforeJunk(name) {
  const found = JUNK.exec(name);
  return (found ? name.slice(0, found.index) : name).trim();
}

// A release name as a title someone reads, and the year when it says one.
function tidy(name) {
  let value = beforeJunk(text(name))
    // A bracketed year is the year; every other bracket is a release tag.
    .replace(/[\[({]\s*((?:19|20)\d{2})\s*[\])}]/g, " $1 ")
    .replace(/\[[^\]]*\]|\([^)]*\)|\{[^}]*\}/g, " ")
    .replace(/[._]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  for (let i = 0; i < 4; i++) value = value.replace(TAIL, "").trim();
  // A release name often carries its site, and a dash the title does not.
  value = value.replace(/^www\s+\S+\s+\S{2,4}\s*[-\u2013:]?\s+/i, "");
  value = value.replace(/\s+[-\u2013]+\s+/g, " ");
  let year;
  const found = [...value.matchAll(/(?:^|\s)((?:19|20)\d{2})(?=\s|$)/g)].pop();
  if (found) {
    year = found[1];
    value = value.slice(0, found.index).trim();
  }
  value = value.replace(/^[\s\-–—:]+|[\s\-–—:]+$/g, "").replace(/\s+-\s*$/, "").trim();
  return { title: value, year };
}

function episodeIn(stem) {
  for (const pattern of PATTERNS) {
    const found = pattern.exec(stem);
    if (!found) continue;
    // The bare E01 pattern has one group: no season, so season 1.
    const single = found.length === 2;
    const season = single ? 1 : Number(found[1]);
    const episode = Number(single ? found[1] : found[2]);
    if (!episode) continue;
    const end = found[3] ? Number(found[3]) : 0;
    return {
      season: season || 1,
      episode,
      episode_end: end > episode ? end : undefined,
      before: stem.slice(0, found.index),
      after: stem.slice(found.index + found[0].length),
    };
  }
  return null;
}

// A torrent of several videos with no S01E02 anywhere: anime and other packs
// number their episodes at the end of the name, as "Black Clover 001". Taken
// only when every file of the torrent carries its own number.
function absoluteNumbers(stems) {
  if (stems.length < 3) return null;
  const found = stems.map((stem) => {
    const name = tidy(stem).title;
    const match = TRAILING_NUMBER.exec(name);
    if (!match) return null;
    // "Part 1", "CD1": the number of a film's half, not of an episode.
    if (/[ ._\-(](?:part|pt|cd|disc|disk)$/i.test(name.slice(0, match.index))) return null;
    const prefix = name.slice(0, match.index).trim();
    if (prefix.length < 2) return null;
    return { prefix: prefix.toLowerCase(), number: Number(match[1]) };
  });
  const counts = new Map();
  for (const one of found) if (one) counts.set(one.prefix, (counts.get(one.prefix) || 0) + 1);
  if (!counts.size) return null;
  // A pack repeats its show's name on every file; a collection does not.
  const [prefix, count] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  if (count < 3 || count < stems.length * 0.6) return null;
  const numbers = found.map((one) => (one && one.prefix === prefix ? one.number : null));
  const used = numbers.filter((number) => number !== null);
  if (new Set(used).size !== used.length) return null;
  return numbers;
}

function safeName(name) {
  let base = text(name).split("/").pop().replace(/[\\\x00-\x1f]/g, "_").replace(/^\.+/, "").trim();
  if (!base) base = "video.mp4";
  const dot = base.lastIndexOf(".");
  const extension = dot > 0 ? base.slice(dot) : "";
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return stem.length > 100 ? stem.slice(0, 100).trim() + extension : base;
}

function videoFiles(torrent, includeUnfinished) {
  const ready =
    torrent.download_finished === true ||
    torrent.download_present === true ||
    torrent.cached === true ||
    /^(completed|cached|uploading)$/i.test(text(torrent.download_state));
  if (!ready && !includeUnfinished) return [];
  const files = Array.isArray(torrent.files) ? torrent.files : [];
  return files.filter((file) => {
    const name = text(file && file.name);
    if (!name || !VIDEO.test(name)) return false;
    if (file.zipped === true) return false;
    const base = name.split("/").pop().replace(VIDEO, "");
    if (EXTRA_ANY.test(base) || EXTRA_END.test(base)) return false;
    if (NOT_A_FEATURE.test(name)) return false;
    return Number.isFinite(Number(file.id));
  });
}

// One rex item for one file of one torrent.
function item(torrent, file, kind) {
  const id = Number(torrent.id);
  const fid = Number(file.id);
  const name = text(file.name);
  const folder = kind === "episode" ? "rexbox-shows" : "rexbox-movies";
  return {
    id: `tb.${id}.${fid}`,
    path: `${folder}/tb-${id}-${fid}/${safeName(name)}`,
    release: `torbox-${id}`,
    kind,
  };
}

// The key opens every file in the account, so it never goes into a message
// that reaches the app's log or an error someone reads.
function redact(message, key) {
  return key ? String(message).split(key).join("***") : String(message);
}

function reason(status, body, key) {
  const detail = body && typeof body === "object" ? text(body.error) || text(body.detail) : "";
  return redact(detail ? `${detail} (HTTP ${status})` : `HTTP ${status}`, key);
}

async function call(url, key) {
  let answer;
  try {
    answer = await fetch(url, {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
    });
  } catch (error) {
    // Never pass on a message that could carry the request, and the key in it.
    throw new Error("Cannot reach api.torbox.app. Check this device's connection.");
  }
  if (answer.status === 401 || answer.status === 403) {
    throw new Error("TorBox rejected the API key. Paste a current key in this addon's settings.");
  }
  if (answer.status === 429) {
    const wait = Number(answer.headers["retry-after"]) || 300;
    throw new Error(`RETRY_AFTER ${Math.min(Math.max(wait, 60), 86400)}: TorBox is rate limiting this key`);
  }
  let body = null;
  try {
    body = await answer.json();
  } catch (error) {
    body = null;
  }
  if (!answer.ok) throw new Error(`api.torbox.app answered ${reason(answer.status, body, key)}`);
  if (!body || body.success === false) {
    throw new Error(`TorBox refused the request: ${reason(answer.status, body, key)}`);
  }
  return body;
}

async function listTorrents(key) {
  const all = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const body = await call(`${API}/v1/api/torrents/mylist?limit=${PAGE}&offset=${page * PAGE}`, key);
    const list = Array.isArray(body.data) ? body.data : [];
    for (const torrent of list) {
      if (torrent && Number.isFinite(Number(torrent.id))) all.push(torrent);
    }
    if (list.length < PAGE) break;
  }
  return all;
}

export default {
  async items({ config }) {
    const key = text(config.api_key).trim();
    if (!key) throw new Error("Set TorBox API key first");
    const includeUnfinished = config.include_unfinished === true;

    const items = [];
    const seen = new Set();
    for (const torrent of await listTorrents(key)) {
      const files = videoFiles(torrent, includeUnfinished);
      if (!files.length) continue;
      const stems = files.map((file) => text(file.name).split("/").pop().replace(VIDEO, ""));
      const numbered = files.length > 1 ? absoluteNumbers(stems) : null;

      files.forEach((file, index) => {
        const name = text(file.name);
        const stem = stems[index];
        const found = episodeIn(stem);
        let entry;
        if (found) {
          const show = tidy(found.before).title || tidy(text(torrent.name)).title || "TorBox";
          entry = {
            ...item(torrent, file, "episode"),
            name: show,
            season: found.season,
            episode: found.episode,
            ...(found.episode_end ? { episode_end: found.episode_end } : {}),
            display: {
              title: tidy(found.after).title || `Episode ${found.episode}`,
              summary: name,
              show: { title: show },
            },
          };
        } else if (numbered && numbered[index] !== null) {
          const show =
            tidy(tidy(stem).title.replace(TRAILING_NUMBER, "")).title ||
            tidy(text(torrent.name)).title ||
            "TorBox";
          entry = {
            ...item(torrent, file, "episode"),
            name: show,
            season: 1,
            episode: numbered[index],
            display: {
              title: `Episode ${numbered[index]}`,
              summary: name,
              show: { title: show },
            },
          };
        } else {
          const label = tidy(stem);
          const imdb = /\btt\d{7,10}\b/i.exec(name);
          entry = {
            ...item(torrent, file, "movie"),
            name: label.title || text(torrent.name) || stem,
            display: {
              title: label.title || text(torrent.name) || stem,
              ...(label.year ? { date: label.year } : {}),
              summary: text(torrent.name) || name,
            },
            ...(imdb ? { ids: { imdb: imdb[0].toLowerCase() } } : {}),
          };
        }
        // One id once, one path once: rex refuses the second of either.
        if (seen.has(entry.id) || seen.has(entry.path)) return;
        seen.add(entry.id);
        seen.add(entry.path);
        items.push(entry);
      });
    }
    return items;
  },

  async open(id, { config }) {
    const key = text(config.api_key).trim();
    if (!key) throw new Error("Set TorBox API key first");
    const found = /^tb\.(\d{1,18})\.(\d{1,18})$/.exec(String(id));
    if (!found) throw new Error(`Not a TorBox file: ${id}`);
    const query = new URLSearchParams({
      token: key,
      torrent_id: found[1],
      file_id: found[2],
    });
    const body = await call(`${API}/v1/api/torrents/requestdl?${query.toString()}`, key);
    const link = text(body.data);
    if (!/^https?:\/\/\S+$/.test(link)) {
      throw new Error("TorBox did not answer with a download link for this file");
    }
    // TorBox needs the key as the token parameter of this call (it answers 422
    // without it, a header is not enough), and the link it answers with can
    // carry that key. The link has to reach rex or nothing plays, so it is
    // handed over as TorBox sends it. Nothing here prints it, and every message
    // this addon throws has the key taken out.
    return { url: link };
  },
};
