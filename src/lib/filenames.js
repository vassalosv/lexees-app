// Filename/id helpers for on-disk meeting artefacts (summary .md, recording,
// video). Pure so they can be unit-tested.

// Greek -> Latin, applied before buildSummaryFilename (which drops all
// non-ASCII) so Greek titles yield meaningful slugs instead of "notes".
const GREEK = {
  α: "a", β: "v", γ: "g", δ: "d", ε: "e", ζ: "z", η: "i", θ: "th", ι: "i", κ: "k",
  λ: "l", μ: "m", ν: "n", ξ: "x", ο: "o", π: "p", ρ: "r", σ: "s", ς: "s", τ: "t",
  υ: "y", φ: "f", χ: "ch", ψ: "ps", ω: "o",
};
export function transliterateGreek(text) {
  return String(text ?? "")
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")   // strip tonos/dialytika
    .replace(/ου/g, "ou")
    .replace(/[α-ως]/g, (c) => GREEK[c] || c);
}

// Server ids must match /^[A-Za-z0-9_-]{1,64}$/.
const MAX_ID = 64;

// "yyyy-mm-dd-slug.md" + unique token -> "yyyy-mm-dd-slug-<6 alnum>", capped
// at 64 chars, so two same-day meetings with the same (or untransliterable)
// title never target the same recording/video/summary name.
export function uniqueMediaBase(summaryFilename, uniq) {
  const base = String(summaryFilename || "notes").replace(/\.md$/, "");
  const sfx = String(uniq ?? "").replace(/[^A-Za-z0-9]/g, "").slice(-6);
  if (!sfx) return base.slice(0, MAX_ID);
  return `${base.slice(0, MAX_ID - sfx.length - 1).replace(/-+$/, "")}-${sfx}`;
}

// Rename target for "Keep Audio Only" recordings.
export function audioOnlyId(dateIsoDay, recId) {
  return `audio-${dateIsoDay}-${String(recId).slice(-6)}`;
}
