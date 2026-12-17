/**
 * Medical knowledge search (retrieval for the chatbot).
 *
 * Corpus: MedlinePlus health topic summaries written by the U.S. National Library of Medicine.
 * Works produced by the U.S. federal government are public domain; see README.md.
 * Built into data/medlineplus.json by scripts/build_medical_knowledge.js.
 *
 * Search is BM25 over passages, run locally. No API key, network or Python is needed.
 * If the corpus file is missing, search returns [] and available() is false.
 */

const fs = require('fs');
const path = require('path');

const DATA_FILE = path.join(__dirname, 'data', 'medlineplus.json');
const K1 = 1.4;
const B = 0.75;

const STOPWORDS = new Set(
  ('a an the of in on and or with to for at from by is are was were be been it its this that these those i me my we you your ' +
    'he she they them their our has have had do does did can could should would will may might not no yes so if then than ' +
    'what which who how when where why about into over under very more most some any all also just only such other')
    .split(' ')
);

let state = null;

function stem(word) {
  return word.replace(/(ies)$/, 'y').replace(/(ing|ed|es|s)$/, '').replace(/(.)\1$/, '$1');
}

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w))
    .map(stem);
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decodeEntities(s) {
  return String(s || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => (ENTITIES[n.toLowerCase()] !== undefined ? ENTITIES[n.toLowerCase()] : m));
}

function htmlToParagraphs(html) {
  const text = decodeEntities(decodeEntities(html)) // summaries are HTML stored as escaped text
    .replace(/<\s*(\/p|br\s*\/?|\/li|\/h\d|\/ul|\/ol)\s*>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<[^>]+>/g, ' ');
  return text
    .split(/\n+/)
    .map((p) => p.replace(/\s+/g, ' ').replace(/\s+([.,;:!?)])/g, '$1').replace(/\(\s+/g, '(').trim())
    .filter((p) => p.length > 0);
}

/** Groups paragraphs into passages of at most maxChars characters. */
function chunkParagraphs(paragraphs, maxChars = 900) {
  const passages = [];
  let current = '';
  // Where the current list (its introduction plus items) starts inside `current`, or -1.
  let listStart = -1;
  for (const p of paragraphs) {
    const isItem = p.startsWith('- ');
    if (current && current.length + p.length + 1 > maxChars) {
      if (isItem && listStart > 0) {
        // Never split a list: move the whole list, with its introduction, to the next passage.
        passages.push(current.slice(0, listStart).trim());
        current = current.slice(listStart).trim();
        listStart = 0;
      } else {
        passages.push(current);
        current = '';
        listStart = -1;
      }
    }
    if (!isItem) {
      listStart = current ? current.length + 1 : 0; // this paragraph may introduce a list
    }
    current = current ? `${current} ${p}` : p;
  }
  if (current) passages.push(current);
  return passages;
}

function attr(tag, name) {
  const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return m ? decodeEntities(m[1]) : '';
}

/**
 * Parses the MedlinePlus health topic XML (https://medlineplus.gov/xml.html).
 * Keeps English topics only. Returns [{ id, title, url, alsoCalled, passages }].
 */
function parseMedlinePlusXml(xml) {
  const topics = [];
  const re = /<health-topic\b([^>]*)>([\s\S]*?)<\/health-topic>/g;
  let m;
  while ((m = re.exec(xml))) {
    const open = m[1];
    const body = m[2];
    if (attr(open, 'language') && attr(open, 'language') !== 'English') continue;
    const summary = (body.match(/<full-summary>([\s\S]*?)<\/full-summary>/) || [])[1] || '';
    const passages = chunkParagraphs(htmlToParagraphs(summary));
    if (passages.length === 0) continue;
    const alsoCalled = [...body.matchAll(/<also-called>([\s\S]*?)<\/also-called>/g)].map((x) => decodeEntities(x[1]).trim());
    topics.push({ id: attr(open, 'id'), title: attr(open, 'title'), url: attr(open, 'url'), alsoCalled, passages });
  }
  return topics;
}

/** Builds a BM25 index over passages. Title and alternative names count twice. */
function buildIndex(topics) {
  const docs = [];
  topics.forEach((t, ti) => {
    const header = [t.title, ...(t.alsoCalled || [])].join(' ');
    t.passages.forEach((p, pi) => {
      const toks = [...tokenize(header), ...tokenize(header), ...tokenize(p)];
      const tf = new Map();
      toks.forEach((w) => tf.set(w, (tf.get(w) || 0) + 1));
      docs.push({ topic: ti, passage: pi, len: toks.length, tf });
    });
  });
  const df = new Map();
  docs.forEach((d) => d.tf.forEach((_, w) => df.set(w, (df.get(w) || 0) + 1)));
  const avgLen = docs.reduce((a, d) => a + d.len, 0) / (docs.length || 1);
  return { topics, docs, df, avgLen, n: docs.length };
}

function idf(index, w) {
  const d = index.df.get(w) || 0;
  return Math.log(1 + (index.n - d + 0.5) / (d + 0.5));
}

function shortenExcerpt(raw, maxChars = 420) {
  // Show list items inline: "Symptoms include: Fever; Rash; Joint pain."
  const text = raw.replace(/:\s*-\s+/g, ': ').replace(/\s+-\s+/g, '; ').replace(/^-\s+/, '');
  if (text.length <= maxChars) return text;
  const cut = text.slice(0, maxChars);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '));
  return (end > 120 ? cut.slice(0, end + 1) : `${cut.trim()}…`).trim();
}

/**
 * Searches an index. Returns the best passage per topic, highest score first.
 * minScore filters weak matches so unrelated topics are not shown.
 */
function searchIndex(index, query, { limit = 2, minScore = 6 } = {}) {
  const q = [...new Set(tokenize(query))];
  if (q.length === 0 || !index || index.n === 0) return [];
  const bestPerTopic = new Map();
  for (const d of index.docs) {
    let score = 0;
    for (const w of q) {
      const f = d.tf.get(w);
      if (!f) continue;
      score += idf(index, w) * ((f * (K1 + 1)) / (f + K1 * (1 - B + (B * d.len) / index.avgLen)));
    }
    if (score <= 0) continue;
    const prev = bestPerTopic.get(d.topic);
    if (!prev || score > prev.score) bestPerTopic.set(d.topic, { ...d, score });
  }
  return [...bestPerTopic.values()]
    .filter((r) => r.score >= minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((r) => {
      const t = index.topics[r.topic];
      return {
        topicIndex: r.topic,
        title: t.title,
        url: t.url,
        excerpt: shortenExcerpt(t.passages[r.passage]),
        score: Number(r.score.toFixed(2)),
        source: 'MedlinePlus, U.S. National Library of Medicine',
      };
    });
}

function load() {
  if (state) return state;
  if (!fs.existsSync(DATA_FILE)) {
    state = { available: false, index: null };
    return state;
  }
  const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  state = { available: true, index: buildIndex(data.topics || []), meta: { builtFrom: data.builtFrom, topics: (data.topics || []).length } };
  return state;
}

// Chatbot condition labels whose MedlinePlus page name differs.
const CONDITION_ALIASES = {
  covid: 'COVID-19',
  influenza: 'flu',
  stomach: 'gastroenteritis',
};

/**
 * How well a topic's names match the condition the chatbot recognised:
 * 2 = a name is exactly the condition, 1 = a name contains it as a word, 0 = no match.
 */
function conditionMatch(topic, conditionHint) {
  const hint = tokenize(conditionHint).join(' ');
  if (!hint) return 0;
  let best = 0;
  for (const name of [topic.title, ...(topic.alsoCalled || [])]) {
    const n = tokenize(name).join(' ');
    if (n === hint) return 2;
    if (` ${n} `.includes(` ${hint} `)) best = 1;
  }
  return best;
}

/**
 * Searches the bundled MedlinePlus corpus. Returns [] when the corpus is not installed.
 * A page is shown only if its name matches the recognised condition, or its text matches the
 * question strongly (score >= strongScore). This keeps unrelated pages out of answers.
 */
function searchKnowledge(query, { limit = 2, conditionHint = '', strongScore = 20 } = {}) {
  const { available, index } = load();
  if (!available) return [];
  const hint = CONDITION_ALIASES[String(conditionHint || '').toLowerCase()] || conditionHint;
  return searchIndex(index, `${query} ${hint}`, { limit: 60, minScore: 0 })
    .map((r) => {
      const match = conditionMatch(index.topics[r.topicIndex], hint);
      return { ...r, match, rank: r.score * (match === 2 ? 2 : match === 1 ? 1.3 : 1) };
    })
    // Exact name match always counts; a partial name match needs a fair text match too.
    .filter((r) => r.match === 2 || (r.match === 1 && r.score >= 12) || r.score >= strongScore)
    .sort((a, b) => b.match - a.match || b.rank - a.rank)
    .slice(0, limit)
    .map(({ topicIndex, match, rank, ...rest }) => rest);
}

function knowledgeStatus() {
  const s = load();
  return { available: s.available, ...(s.meta || {}) };
}

module.exports = {
  searchKnowledge,
  knowledgeStatus,
  parseMedlinePlusXml,
  buildIndex,
  searchIndex,
  tokenize,
  chunkParagraphs,
  htmlToParagraphs,
  DATA_FILE,
};
