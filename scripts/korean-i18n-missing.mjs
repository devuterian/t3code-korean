// Lists Korean catalog entries that still need work: `node scripts/korean-i18n-missing.mjs [--json out]`.
// An entry needs work when ko.json still holds the English text (new key from `gt generate`) or
// uses 합쇼체 or a conflicting fork term. Product names and pure variable strings are skipped.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const ROOT = NodePath.join(import.meta.dirname, "..");
const APPS = ["web", "mobile", "desktop"];
const isFormal = (value) =>
  /ㅂ니[다까]|십시오|하시겠|해 주세요/.test(value) ||
  // Hangul syllables have 28 final consonant slots. Final ㅂ (slot 17) also covers 엽니다 and 채웁니다.
  value
    .matchAll(/([가-힣])니[다까]/gu)
    .some(([, syllable]) => (syllable.charCodeAt(0) - 0xac00) % 28 === 17);
const hasConflictingTerm = (source, translation) =>
  (/\bproviders?\b/i.test(source) && /제공자|공급자/.test(translation)) ||
  (/\b(?:un)?snooz/i.test(source) && translation.includes("다시 알림"));
const KEEP_ENGLISH = new Set([
  "CPU",
  "Conventional Commits",
  "Dev",
  "DM Sans",
  "Face ID",
  "Git",
  "Git URL",
  "HTML",
  "Linux/WSL",
  "MCP URL",
  "MesloLGS NF",
  "Nightly",
  "PAIRCODE",
  "PDF",
  "PID",
  "T3 Connect",
  "Tailscale HTTPS",
  "URL",
  "zen",
]);

const text = (value) =>
  typeof value === "string"
    ? value
    : Array.isArray(value)
      ? value.map(text).join(" ")
      : value && typeof value === "object"
        ? Object.values(value).map(text).join(" ")
        : "";

// Units, abbreviations and GT's JSX markers read the same in Korean.
const NEUTRAL_WORDS = new Set(["KB", "MB", "GB", "ms", "px", "PR", "vs", "span"]);
// GT encodes an interpolated value as a nested one-element array, e.g. [["label"], ": ", ["value"]].
const literalText = (value) =>
  Array.isArray(value)
    ? value
        .filter(
          (part) =>
            !(
              Array.isArray(part) &&
              part.length === 1 &&
              typeof part[0] === "string" &&
              /^[a-zA-Z_]\w*$/.test(part[0])
            ),
        )
        .map(text)
        .join(" ")
    : text(value);
const words = (value) =>
  (
    literalText(value)
      .replace(/\{[^{}]*\}/g, "")
      .replace(/_gt_value_\d+/g, "")
      .match(/[A-Za-z]{2,}/g) ?? []
  ).filter((word) => !NEUTRAL_WORDS.has(word));

export function koreanEntriesToReview(en, ko) {
  const entries = [];
  for (const [key, source] of Object.entries(en)) {
    const value = ko[key];
    const untranslated =
      JSON.stringify(value) === JSON.stringify(source) &&
      !KEEP_ENGLISH.has(text(source)) &&
      words(source).length > 0;
    const translation = text(value);
    if (untranslated || isFormal(translation) || hasConflictingTerm(text(source), translation)) {
      entries.push({ key, en: source, ko: untranslated ? null : value });
    }
  }
  return entries;
}

if (import.meta.main) {
  const report = {};
  for (const app of APPS) {
    const dir = NodePath.join(ROOT, "apps", app, "src/i18n/translations");
    const en = JSON.parse(NodeFS.readFileSync(NodePath.join(dir, "en.json"), "utf8"));
    const ko = JSON.parse(NodeFS.readFileSync(NodePath.join(dir, "ko.json"), "utf8"));
    report[app] = koreanEntriesToReview(en, ko);
  }
  const jsonIndex = process.argv.indexOf("--json");
  if (jsonIndex !== -1) {
    NodeFS.writeFileSync(process.argv[jsonIndex + 1], `${JSON.stringify(report, null, 2)}\n`);
  }
  for (const app of APPS) {
    console.log(`${app}: ${report[app].length} to translate`);
    for (const entry of report[app].slice(0, 20)) console.log(`  ${entry.key} ${text(entry.en)}`);
  }
}
