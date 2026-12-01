// Live speaker tracking for the "who is talking" column.
//
// Each utterance arrives with a voice embedding (unit vector). The tracker
// matches it to a speaker already heard in this meeting, to a saved voice
// profile (a person the user named in an earlier meeting), or opens a new
// anonymous speaker. Naming a speaker teaches the tracker (and the saved
// profile) that voice, so later utterances, and later meetings, are labelled
// automatically. Pure logic; persistence is the caller's job (profiles()).

export const cosine = (a, b) => {
  if (!a || !b || a.length !== b.length || !a.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
};

const normalize = (v) => {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  return v.map((x) => x / n);
};

const addScaled = (sum, v, w = 1) => {
  if (!sum) return v.map((x) => x * w);
  return sum.map((x, i) => x + v[i] * w);
};

const sameName = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();

export class SpeakerTracker {
  // profileThreshold: similarity to adopt a saved profile; clusterThreshold:
  // similarity to join a speaker already heard in this meeting. The profile
  // bar is higher because a wrong name is worse than an anonymous label.
  constructor({ profiles = [], profileThreshold = 0.5, clusterThreshold = 0.4 } = {}) {
    this.profileThreshold = profileThreshold;
    this.clusterThreshold = clusterThreshold;
    this._profiles = profiles
      .filter((p) => p?.name && Array.isArray(p.embedding) && p.embedding.length)
      .map((p) => ({ ...p, embedding: normalize(p.embedding), samples: p.samples || 1 }));
    this.speakers = [];   // {id, name, sum, centroid, count, profileId}
    this._seq = 0;
  }

  _centroid(s) { return normalize(s.sum); }

  // `embedding` may be null: a speaker created by hand (no voice model available)
  // is just a label until a voice is attached via reinforce().
  _make(embedding, extra = {}) {
    const n = ++this._seq;
    const s = { id: `s${n}`, num: n, name: null, sum: embedding ? embedding.slice() : null, count: embedding ? 1 : 0, profileId: null, ...extra };
    s.centroid = s.sum ? this._centroid(s) : null;
    this.speakers.push(s);
    return s;
  }

  // Open a new speaker (optionally from a voice) without matching: the user said
  // "this utterance is somebody else".
  spawn(embedding = null) {
    return this._make(Array.isArray(embedding) && embedding.length ? normalize(embedding) : null).id;
  }

  _absorb(s, embedding, weight = 1) {
    s.sum = addScaled(s.sum, embedding, weight);
    s.count += weight;
    s.centroid = this._centroid(s);
  }

  // -> {speakerId, similarity, source: "cluster" | "profile" | "new" | "none"}
  identify(embedding) {
    if (!Array.isArray(embedding) || !embedding.length) return { speakerId: null, similarity: 0, source: "none" };
    const e = normalize(embedding);

    let bestS = null, bestSSim = -1;
    for (const s of this.speakers) {
      if (!s.centroid) continue;   // hand-made speaker without a voice yet
      const sim = cosine(e, s.centroid);
      if (sim > bestSSim) { bestSSim = sim; bestS = s; }
    }
    let bestP = null, bestPSim = -1;
    for (const p of this._profiles) {
      if (this.speakers.some((s) => s.profileId === p.id)) continue;   // already present this meeting
      const sim = cosine(e, p.embedding);
      if (sim > bestPSim) { bestPSim = sim; bestP = p; }
    }

    if (bestP && bestPSim >= this.profileThreshold && bestPSim > bestSSim) {
      const s = this._make(bestP.embedding, { name: bestP.name, profileId: bestP.id, count: Math.min(3, bestP.samples) });
      this._absorb(s, e);
      return { speakerId: s.id, similarity: bestPSim, source: "profile" };
    }
    if (bestS && bestSSim >= this.clusterThreshold) {
      this._absorb(bestS, e);
      return { speakerId: bestS.id, similarity: bestSSim, source: "cluster" };
    }
    const s = this._make(e);
    return { speakerId: s.id, similarity: 1, source: "new" };
  }

  get(speakerId) { return this.speakers.find((s) => s.id === speakerId) || null; }

  // Teach the tracker that `embedding` is `speakerId` (the user corrected one utterance).
  reinforce(speakerId, embedding) {
    const s = this.get(speakerId);
    if (s && Array.isArray(embedding) && embedding.length) this._absorb(s, normalize(embedding));
  }

  // Name a speaker. If another speaker already has that name the two are the
  // same person: they merge. The saved profile is created or refined from the
  // speaker's voice. -> {speakerId, mergedFrom: id | null}
  assign(speakerId, rawName) {
    const name = String(rawName || "").trim().slice(0, 80);
    const s = this.get(speakerId);
    if (!s || !name) return { speakerId, mergedFrom: null };

    let target = s;
    let mergedFrom = null;
    const twin = this.speakers.find((o) => o.id !== s.id && sameName(o.name, name));
    if (twin) {
      if (s.sum) twin.sum = addScaled(twin.sum, s.sum);
      twin.count += s.count;
      twin.centroid = twin.sum ? this._centroid(twin) : null;
      this.speakers = this.speakers.filter((o) => o.id !== s.id);
      target = twin;
      mergedFrom = s.id;
    } else {
      s.name = name;
    }

    // Profile: refine the existing one of that name or create it (needs a voice).
    const voice = target.centroid;
    if (!voice) return { speakerId: target.id, mergedFrom };
    let prof = this._profiles.find((p) => sameName(p.name, name));
    if (prof) {
      const w = Math.min(prof.samples, 5);
      prof.embedding = normalize(addScaled(prof.embedding.map((x) => x * w), voice));
      prof.samples += 1;
      prof.name = name;
      prof.updated = new Date().toISOString();
    } else {
      prof = { id: `v${Date.now().toString(36)}${this._profiles.length}`, name, embedding: voice, samples: 1, updated: new Date().toISOString() };
      this._profiles.push(prof);
    }
    target.profileId = prof.id;
    return { speakerId: target.id, mergedFrom };
  }

  // Remove a saved profile by id (the live speaker keeps its name for this meeting).
  forgetProfile(profileId) {
    this._profiles = this._profiles.filter((p) => p.id !== profileId);
    for (const s of this.speakers) if (s.profileId === profileId) s.profileId = null;
  }

  profiles() { return this._profiles.map((p) => ({ ...p })); }

  // Display label: the name, else a stable "Speaker N" (order of first appearance).
  label(speakerId) {
    const s = this.get(speakerId);
    if (!s) return "";
    return s.name || `Speaker ${s.num}`;
  }
}
