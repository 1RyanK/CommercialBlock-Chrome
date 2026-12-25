# CommercialBlock for Chrome

> [!WARNING]
> **Experimental AI-generated port · 0.1.3-alpha**
>
> ChatGPT adapted this unofficial Chrome version from [CommercialBlock for Firefox](https://github.com/Callofdutygamer1950/CommercialBlock) by **Callofdutygamer1950**. It can miss ads or skip part of a show. Live YouTube TV playback and the production community service have not been tested. This port has had no independent security audit. Review the code before installing.

CommercialBlock looks for timed commercial breaks in the YouTube TV desktop player. When a DVR recording reaches a listed break, the extension asks the player to seek just past its end. By default, the extension uses the player’s timestamps and the breaks you save locally. You can add missing breaks yourself.

## Install in desktop Chrome

1. Download the ZIP from the branch you want to test using **Code → Download ZIP**. Extract it to a folder you can keep.
2. Enter `chrome://extensions` in Chrome’s address bar. Enable **Developer mode**.
3. Click **Load unpacked**. Select the extracted **`extension`** folder that directly contains `manifest.json`.
4. Reload any open [YouTube TV](https://tv.youtube.com/) tabs. Open a completed DVR recording and click CommercialBlock in the Extensions menu. Leave community access off for a local test.

Use an up-to-date Chrome desktop build. The manifest sets Chrome 111 as the minimum. No build, developer account or Web Store listing is required.

**Updating an existing copy** · Unpacked copies do not update automatically. To keep your saved marks, copy the contents of the new `extension` folder into the one Chrome already loads. Replace matching files, click **Reload** on the CommercialBlock card at `chrome://extensions` and refresh the YouTube TV tab. Removing the extension clears its local storage.

## During playback

| Control | What it does |
| --- | --- |
| Timeline marks | Yellow marks show YouTube TV’s timed breaks. Purple shows the extra time inferred by clustering. Green shows saved or community breaks. |
| **Cluster ad starts (experimental)** | Looks for an earlier start when YouTube TV lists only the last part of a break. Off by default. Requires **DVR breaks listed by YouTube TV**. |
| **✕ Close skip notice** | Dismisses the notice and keeps playing from the end of the break. The notice still disappears automatically if you leave it alone. |
| **Undo** | Returns to the skipped break and ignores that range for this recording session. Leave skip notices on to see this button. |
| **Still ads?** | Starts a mark from YouTube TV’s estimate. Press `;` when the program resumes and review both endpoints. |
| **Mark commercial** or `;` twice | Marks the start and end. Preview and adjust the times, then choose **Save locally**. Press Escape to cancel. |
| **Saved on this device** | Export saved marks to JSON or delete individual entries. Saved marks apply automatically even with community access off. |
| **Use community breaks and enable sharing** | Requests access to the original project’s Supabase server. This enables lookups. Sharing and voting take separate clicks. See [Privacy and permissions](PRIVACY.md) first. |
| **On-demand ad clips** | Optional experiment for separate ad videos. It attempts to seek to the end, then tries muted fast playback if the clip keeps restarting. Off by default. |

The top switch pauses the extension. The separate **Skip ad** setting clicks an available player button. This can work independently of the experimental on-demand option.

## Test an earlier start

1. Open a completed DVR recording and enable **Cluster ad starts (experimental)**. Leave **Skip notices with Undo** on under **Display and diagnostics**.
2. Check **Earlier starts** in the popup. For example, if the player lists 21:00–21:30 and gives two more starts at 20:00 and 20:30, the extension can skip from 20:00 to 21:30.
3. Play from a few seconds before a purple mark. Check that the movie resumes at the right moment. If the skip cuts into the movie, click **Undo**. Turn clustering off to restore the usual behavior.

Clustering needs at least two distinct starts without end times immediately before a fully timed player break. Each gap must be within one second of 15 or 30 seconds. It can move the start up to 90 seconds earlier and keeps the listed end. It leaves saved and community ranges alone.

**No extra ad starts reported** means the player supplied no usable start-only timestamps. **No matching clusters** means the extra timestamps did not qualify. In either case the normal skip rules still apply. Clustering runs locally without reading video frames or requesting extra permissions.

## Diagnose missing purple markers

1. Play a completed DVR recording. In the popup, check **DVR breaks listed by YouTube TV**, **Cluster ad starts** and **Display and diagnostics → Breaks on the progress bar**.
2. Under **Display and diagnostics**, select **Start log**. Close the popup and play through a break that the extension misses or skips only partly.
3. Before switching recordings, reopen the popup and select **Download log**. The file is named `commercialblock-diagnostics.json`. You can also download a single snapshot without starting a session.
4. Choose **Clear log** to stop and discard the session. Refreshing the tab, pausing the extension or changing recordings also clears it.

Each snapshot summarizes the player’s timestamps and counts, the reason a cluster matched or failed, and whether the extension drew a marker. The log lists gaps in seconds going backward from the listed break. A gap that stopped the search may appear last. The recording’s title and ID are excluded. Review the log before sharing it. The separate **Export JSON** button for saved marks includes private recording links.

## Limits and troubleshooting

- Only desktop `https://tv.youtube.com/` is supported. Live broadcasts flagged by the player, Incognito windows, regular YouTube and TV or mobile apps are outside the scope of this port.
- Open the popup to see the detected break times. Some recordings have no usable list, partial markers or a different timeline. If the player’s metadata is missing, saved and optional community marks may still work on a finite video.
- The extension waits for a seekable range and stops retrying a refused jump after two attempts. Changes to the player can break detection. On-demand skipping is especially uncertain.
- If nothing happens, check that the extension is enabled, reload the TV tab, select a recording and check its timestamps in the popup. For [bug reports](https://github.com/1RyanK/CommercialBlock-Chrome/issues), include your Chrome version, DVR or on-demand status and steps to reproduce. Redact IDs, titles, account details and URLs.

## Tests

From the repository root, use Node.js 22 or newer for the dependency-free tests.

```sh
node --test tests/*.test.js
```

The browser test uses a clean Playwright Chromium profile. It loads the actual unpacked extension and serves a simulated recording in place of the TV site. It does not require credentials. Playwright is only a test dependency.

```sh
npm install --no-save --no-package-lock --ignore-scripts playwright@1.66.1
npx playwright install chromium
node tests/chromium.js
```

For a real playback check, find a completed recording with a listed break, play from five seconds before the yellow mark, and try **Undo**. Check that another recording has its own marks. A simulated player cannot verify current production metadata, ad behavior or account-specific playback restrictions.

## Credit and license

Based on [CommercialBlock 1.0.1, commit 2deffbb](https://github.com/Callofdutygamer1950/CommercialBlock/tree/2deffbb38fea60dbd6f6cf484ba84167ed38caa0) by Callofdutygamer1950. Credit for the original player integration, break logic, UI, icons, community protocol and test fixtures belongs to the upstream project.

The Chrome port was modified on 2026-12-24 and 2026-12-25. Changes include the MV3 manifest and worker, Chrome messaging, optional community permissions, local saving, playback guards, optional ad clustering, popup controls and tests. The original icons and segment tests are preserved. The sources run directly from `extension/`. The upstream database schema is available [in the original repository](https://github.com/Callofdutygamer1950/CommercialBlock/blob/2deffbb38fea60dbd6f6cf484ba84167ed38caa0/supabase/setup.sql).

Distributed under the [GNU General Public License v3.0](LICENSE), without warranty. This independent port has no affiliation with Google, YouTube or the original developer.
