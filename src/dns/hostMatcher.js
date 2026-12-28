// Host-pattern matching for overrideHosts / blockHosts.
//
// Patterns are matched as DNS-name suffixes, case-insensitively:
//   example.com      -> example.com and every *.example.com
//   *.example.com    -> same (the leading "*." is accepted for compatibility)
//   nintendo.*       -> nintendo.com, nintendo.co.jp, foo.nintendo.co.jp, ...
//
// In a pattern label, "*" matches one or more whole labels (it never crosses
// into a different literal label position, but may span several trailing
// labels, which makes `nintendo.*` future-proof for new regional TLDs).

function normalizeName(name) {
  return String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/\.+$/, "");
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function labelToRegex(label) {
  if (label === "*") return "(?:[^.]+\\.)*[^.]+";
  if (label.includes("*")) {
    return label
      .split("*")
      .map(escapeRegex)
      .join("[^.]*");
  }
  return escapeRegex(label);
}

function patternToRegex(pattern) {
  const labels = pattern.split(".").filter(Boolean);
  if (!labels.length) return null;
  const body = labels.map(labelToRegex).join("\\.");
  // Allow any number of leading labels (subdomains), anchored at the end.
  return new RegExp(`(?:^|\\.)${body}$`, "i");
}

/**
 * Normalize and compile a list of host patterns into a fast matcher function.
 * Invalid entries are ignored, and a non-array input yields a matcher that
 * matches nothing (so malformed config can never make blocking throw or
 * accidentally match everything).
 */
export function compileMatcher(patterns) {
  const regexes = [];
  const seen = new Set();

  for (const raw of Array.isArray(patterns) ? patterns : []) {
    if (typeof raw !== "string") continue;
    let p = normalizeName(raw);
    if (!p) continue;

    // Accept entries copied with a leading wildcard or leading dots.
    if (p.startsWith("*.")) p = p.slice(2);
    p = p.replace(/^\.+/, "");
    if (!p) continue;

    // Reject junk (URLs, whitespace, host:port, etc.) rather than letting it
    // silently build a dangerous regex.
    if (!/^[a-z0-9*_.-]+$/i.test(p)) continue;

    if (seen.has(p)) continue;
    seen.add(p);

    const re = patternToRegex(p);
    if (re) regexes.push(re);
  }

  return function matches(name) {
    const n = normalizeName(name);
    if (!n) return false;
    for (const re of regexes) {
      if (re.test(n)) return true;
    }
    return false;
  };
}
