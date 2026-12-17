/**
 * Builds modules/medical-knowledge/data/medlineplus.json from the MedlinePlus health topic XML.
 * Get the XML from https://medlineplus.gov/xml.html (file mplus_topics_YYYY-MM-DD.xml, or the
 * compressed .zip, unzipped). Usage: node scripts/build_medical_knowledge.js <path-to-xml>
 */
const fs = require('fs');
const path = require('path');
const { parseMedlinePlusXml, DATA_FILE } = require('../modules/medical-knowledge');

const src = process.argv[2];
if (!src || !fs.existsSync(src)) {
  console.error('Usage: node scripts/build_medical_knowledge.js <mplus_topics_YYYY-MM-DD.xml>');
  process.exit(1);
}
const topics = parseMedlinePlusXml(fs.readFileSync(src, 'utf8'));
if (topics.length === 0) {
  console.error('No English health topics with summaries were found. Is this the MedlinePlus health topic XML?');
  process.exit(1);
}
const out = {
  source: 'MedlinePlus health topic summaries, U.S. National Library of Medicine (https://medlineplus.gov)',
  license: 'Public domain: works of the U.S. federal government are not copyrighted. See https://medlineplus.gov/about/using/usingcontent/',
  builtFrom: path.basename(src),
  topics,
};
fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
fs.writeFileSync(DATA_FILE, JSON.stringify(out));
const passages = topics.reduce((a, t) => a + t.passages.length, 0);
console.log(`Wrote ${topics.length} topics and ${passages} passages to ${path.relative(process.cwd(), DATA_FILE)}`);
