// CommercialBlock Chrome port, 2026-12-24. Shared by the popup, worker and isolated content script.
"use strict";

globalThis.CB_DEFAULTS = Object.freeze({
  enabled: true,
  useYouTube: true,
  clusterStarts: false,
  useCommunity: false,
  autoClickSkipAd: true,
  skipOnDemandAds: false,
  showNotice: true,
  showMarkers: true,
  debug: false
});
