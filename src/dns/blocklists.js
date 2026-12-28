// Built-in DNS block presets.
//
// Each entry blocks the host itself and every subdomain (see hostMatcher.js);
// a "*" label matches one or more labels, so `nintendo.*` also covers every
// regional Nintendo domain (nintendo.co.jp, nintendo.com.br, nintendo.de, ...).

export const PLAYSTATION_BLOCK_HOSTS = [
  // Update / download / content-delivery servers
  "update.playstation.net",
  "update.playstation.org.edgesuite.net",
  "dl.playstation.net",
  "gst.prod.dl.playstation.net",
  // PSN / community / network services
  "community.playstation.net",
  "net.playstation.net",
  "ena.net.playstation.net",
  "post.net.playstation.net",
  "stun.playstation.net",
  "km.playstation.net",
  "api.playstation.com",
  "feature.api.playstation.com",
  // PlayStation / PSN / Sony-account apex domains (cover all subdomains)
  "playstation.com",
  "playstation.net",
  "psndl.net",
  "playstation.com.cn",
  "playstation.com.br",
  "playstation.com.hk",
  "playstation.com.tw",
  "playstation.com.mx",
  "playstation.com.au",
  "playstation.com.edgesuite.net",
  "playstation.net.edgesuite.net",
  "playstation.org",
  "sonyentertainmentnetwork.com",
  "gaikai.com",
  "playstation-cloud.net",
  "playstation-cloud.com",
  "scea.com",
  "ribob01.net",
  "sony.akadns.net",
  "a192.d.akamai.net",
];

export const NINTENDO_BLOCK_HOSTS = [
  // Nintendo-owned apex domains — blocks Switch 1 and Switch 2 system updates
  // (sun/atumn/aqua.p01.lp1.d4c...), eShop (eshop.nintendo.net), accounts
  // (accounts.nintendo.com), eLicenses (dragons.nintendo.net), NPLN/NEX online
  // play, BCAT news, telemetry (receive.p01.lp1.dg/er...), parental controls,
  // system transfer, NSO and every other *.nintendo.net / *.nintendo.com host.
  "nintendo.com",
  "nintendo.net",
  "nintendo.jp",
  "nintendo.co.jp",
  "nintendo.co.uk",
  "nintendo-europe.com",
  "nintendowifi.net", // legacy connection test (Switch 1: conntest.nintendowifi.net)
  "nintendoswitch.com",
  "nintendoswitch.com.cn",
  "nintendoswitch.cn",
  "nintendods.cz",
  // Wildcards cover every current and future regional Nintendo ccTLD/domain.
  "nintendo.*",
  "nintendoswitch.*",
  // Nintendo telemetry / save-upload buckets hosted on AWS S3.
  "nega-lp1-upload.s3.us-east-1.amazonaws.com",
  "scsi-upload-lp1.s3.us-west-2.amazonaws.com",
  // Public DoH resolvers: Switch 1/2 have no native DoH, but blocking these
  // stops applets/webviews from using a public resolver to bypass this host.
  "dns.google",
  "cloudflare-dns.com",
  "dns.quad9.net",
];

export const BLOCK_PRESETS = {
  playstation: {
    label: "PlayStation (PS4 / PS5)",
    hosts: PLAYSTATION_BLOCK_HOSTS,
  },
  nintendo: {
    label: "Nintendo (Switch 1 + Switch 2)",
    hosts: NINTENDO_BLOCK_HOSTS,
  },
  both: {
    label: "PlayStation + Nintendo",
    hosts: [...PLAYSTATION_BLOCK_HOSTS, ...NINTENDO_BLOCK_HOSTS],
  },
};

export function listBlockPresets() {
  return Object.entries(BLOCK_PRESETS).map(([id, preset]) => ({
    id,
    label: preset.label,
    hosts: preset.hosts,
  }));
}
