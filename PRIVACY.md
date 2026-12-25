# CommercialBlock for Chrome · Privacy and permissions

Updated 2026-12-25 for the unofficial Chrome alpha. Adapted from [CommercialBlock’s privacy notice](https://github.com/Callofdutygamer1950/CommercialBlock/blob/2deffbb38fea60dbd6f6cf484ba84167ed38caa0/PRIVACY.md).

## Default behavior

The extension reads the recording ID from the watch URL, player metadata, ad markers, playback time and visible player controls on `https://tv.youtube.com/*`. It uses these to draw markers, control playback and show the popup. The extension makes no community requests by default. YouTube TV still makes its own requests as you watch.

Chrome’s local extension storage holds settings, estimated skip totals and breaks you choose to save. A saved break can include the recording ID, title, channel ID, duration, times and save date. The **Export JSON** button for saved breaks includes titles and recording links. Treat those files as private. Console logging is off by default.

## Cluster diagnostics

**Download log** generates a local JSON report for the current recording. The report contains the extension version, relevant switches, recording duration, playback positions, ad timings, rejection counts, clustering decisions and timeline marker counts. It excludes titles, recording and channel IDs, links, account details, saved-mark records and raw player responses. Timing patterns may still reveal what you watched.

**Start log** optionally keeps the last 12 distinct snapshots and 24 skip or Undo events in memory in that tab. **Clear log**, reloading, pausing the extension or changing recordings ends the session and discards its history. Downloaded files stay on your device until you delete them. The extension never uploads this report, including when community access is enabled.

## Permissions and boundaries

| Access | Purpose |
| --- | --- |
| Content scripts on `https://tv.youtube.com/*` | The page bridge reads the player and seeks. An isolated script controls the overlay and extension messages. This match includes the home page so navigation to a recording works without a reload. |
| `storage` | Save preferences, statistics and local marks. Community actions can also save a random installation ID and votes. |
| Optional `https://sljobjxlflqlqjvuwrua.supabase.co/*` | Contact the original project’s community server only with opt-in and Chrome permission. |
| Active tab ID | The popup asks the current tab’s content script for its status. It requests no `tabs`, browsing history, cookie or downloads permissions. |

The manifest excludes Incognito. No analytics, remote executable code or third-party ad lists are bundled. The page can observe the player actions, overlay and bridge messages. Page metadata and community submissions can be inaccurate. The extension checks the recording ID, message source and break bounds, but cannot independently establish what is an ad.

## When community access is enabled

The original project’s service is external to this port. The worker uses HTTPS POST requests to three fixed functions under `/rest/v1/rpc/`. It omits credentials and referrer, rejects redirects, uses a public Supabase client key and times out after eight seconds.

| Trigger | Function | Data sent |
| --- | --- | --- |
| Load or refresh a recording | `get_segments` | The first four hexadecimal characters of SHA-256 of its recording ID. Matching is completed locally. |
| Choose **Share with community** or confirm **Share all with community** | `submit_segment` | Full recording ID, break start and end, recording duration and channel ID when available, plus a random installation ID. |
| Click a vote | `vote_segment` | Community break ID, vote and the same random installation ID. |

The server can see your IP address and request timing. A short hash prefix may narrow down what you watch. It does not guarantee anonymity. The random ID links submissions and votes. Service availability, server logs, retention and the deployed database rules have not been independently verified.

## Controls

Turning off community access stops new lookups and requests removal of the optional host permission. This does not retract information already sent. Turning off the top switch pauses the extension and keeps your preferences. Delete local marks from the popup or remove the extension to clear its local storage. Exported files remain wherever you saved them. For server-side removal requests, contact the [upstream operator](https://github.com/Callofdutygamer1950/CommercialBlock). Avoid posting viewing data or installation IDs publicly.
