# RexBox – TorBox integration for Rex (Android)

**RexBox** is a custom [rex-addons](https://github.com/debridmediamanager/rex-addons) source that talks **directly** to the [TorBox API](https://api-docs.torbox.app/). It removes the need for AIOStreams / Stremio addon chains when you only need your existing TorBox library.

## Status

| Phase | Feature | Status |
|-------|---------|--------|
| 1 | Browse TorBox library + play files already in account | **Implemented (0.1.0)** |
| 2 | TMDB metadata / posters | Planned |
| 3 | On-demand discovery + cached availability | Planned |
| 4 | Playback ranking / retries | Planned |

Phase 1 acceptance: a video that is already present and ready in your TorBox account appears in Rex and plays.

## Requirements

- [Rex for Android](https://rex.debridmediamanager.com/) (or any environment that hosts rex-addons)
- A TorBox account and **API key** (TorBox Settings → API key)
- Network access from the device/host running the addon to `api.torbox.app` and TorBox CDN hosts

## Install on Android (Rex)

1. Open **Addons** in Rex.
2. Under **Add a repository**, paste:
   ```
   https://github.com/dwivedishailendra93-oss/rebox-torbox
   ```
3. Install the **RexBox TorBox** addon.
4. Open the addon **Settings** and paste your TorBox API key (secret field).
5. Save. Wait for the first sync (refresh interval is 30 minutes; you can force a sync from the app).
6. Ready titles appear under the addon source. Press play to resolve a CDN link via TorBox `requestdl`.

## Configuration

| Setting | Type | Default | Notes |
|---------|------|---------|-------|
| TorBox API Key | secret | — | Required. Never committed or logged. |
| Only completed / cached | bool | true | Skips incomplete/failed torrents. |
| Torrents per page | number | 100 | API pagination size. |

## How it works (Phase 1)

1. `items()` calls `GET /v1/api/torrents/mylist` (paginated).
2. Each torrent’s `files` array is scanned for video extensions:  
   `mkv, mp4, m4v, avi, mov, webm, ts, m2ts, mpg, mpeg`.
3. One Rex item is created per playable file (`id = tb-<torrent_id>-<file_id>`).
4. `open(id)` calls `GET /v1/api/torrents/requestdl?token=…&torrent_id=…&file_id=…` and returns the CDN URL to Rex.

## Security

- API key is stored only in Rex addon configuration (`type: secret`).
- Key is never written into source, logs, or item metadata.
- Playback URLs are obtained at open time; do not share permanent links that embed your key.

## Development

```
addons/rexbox-torbox/
  manifest.json
  main.js
```

Follow the official contract:  
https://github.com/debridmediamanager/rex-addons/blob/main/docs/writing-addons.md

TorBox API reference:  
https://api-docs.torbox.app/

## Limitations (current)

- No TMDB / artwork (Phase 2).
- No search or “add torrent from discovery” (Phase 3).
- Episode matching is filename-based only for display names; no season/episode metadata yet.
- Large libraries: pagination is implemented, but very large accounts may need tuning of `page_size` and `refresh_minutes`.
- CDN host patterns are broad (`*`) so that TorBox edge domains work; tighten `hosts` once the exact CDN patterns are confirmed on your account.

## License

MIT (or as stated in the repository root LICENSE when added).
