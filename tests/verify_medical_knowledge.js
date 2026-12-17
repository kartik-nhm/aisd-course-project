/**
 * Verifies MedlinePlus parsing, chunking and BM25 search on a small hand-written sample.
 * Also checks the real corpus, if it is installed.
 */
const assert = require('assert');
const mk = require('../modules/medical-knowledge');

const SAMPLE = `<?xml version="1.0"?><health-topics>
<health-topic title="Dengue" url="https://medlineplus.gov/dengue.html" id="1" language="English">
<also-called>Breakbone fever</also-called>
<full-summary>&lt;p&gt;Dengue is an infection caused by a virus spread by mosquitoes. Symptoms include a high fever, severe headache, pain behind the eyes, joint and muscle pain, and a rash.&lt;/p&gt;&lt;p&gt;There is no specific medicine. Rest and drink plenty of fluids.&lt;/p&gt;</full-summary>
</health-topic>
<health-topic title="Malaria" url="https://medlineplus.gov/malaria.html" id="2" language="English">
<full-summary>&lt;p&gt;Malaria is a serious disease caused by a parasite spread by mosquito bites. Symptoms include fever, chills and sweating.&lt;/p&gt;</full-summary>
</health-topic>
<health-topic title="Dengue (Spanish)" url="https://medlineplus.gov/spanish/dengue.html" id="3" language="Spanish">
<full-summary>&lt;p&gt;El dengue es una infeccion.&lt;/p&gt;</full-summary>
</health-topic>
<health-topic title="Sprains and Strains" url="https://medlineplus.gov/sprainsandstrains.html" id="4" language="English">
<full-summary>&lt;p&gt;A sprain is a stretched or torn ligament.&lt;/p&gt;</full-summary>
</health-topic>
</health-topics>`;

const topics = mk.parseMedlinePlusXml(SAMPLE);
assert.strictEqual(topics.length, 3, 'English topics only');
assert.deepStrictEqual(topics[0].alsoCalled, ['Breakbone fever']);
assert.ok(!/[<>]|&lt;/.test(topics[0].passages.join(' ')), 'HTML removed from passages');
console.log('  ok parse: English only, HTML stripped, alternative names kept');

const index = mk.buildIndex(topics);
const dengue = mk.searchIndex(index, 'high fever with pain behind the eyes and rash', { minScore: 0 });
assert.strictEqual(dengue[0].title, 'Dengue');
const malaria = mk.searchIndex(index, 'fever chills sweating after mosquito bite', { minScore: 0 });
assert.strictEqual(malaria[0].title, 'Malaria');
assert.deepStrictEqual(mk.searchIndex(index, 'hello how are you', { minScore: 0 }), [], 'no match for small talk');
assert.ok(dengue[0].url.startsWith('https://medlineplus.gov/'), 'source link returned');
console.log('  ok search: ranks the right topic, nothing for small talk, links included');

const long = mk.chunkParagraphs(Array.from({ length: 10 }, () => 'x'.repeat(200)), 900);
assert.ok(long.every((p) => p.length <= 900), 'passages stay within size');
console.log('  ok chunking keeps passages within 900 characters');

const status = mk.knowledgeStatus();
if (status.available) {
  const real = mk.searchKnowledge('dengue fever joint pain rash');
  assert.ok(real.length > 0 && /dengue/i.test(real[0].title), 'real corpus finds dengue');
  console.log(`  ok real corpus (${status.topics} topics): "${real[0].title}"`);
} else {
  console.log('  note: real corpus not installed; skipped real-corpus check');
}
console.log('MEDICAL KNOWLEDGE VERIFICATION PASSED');
