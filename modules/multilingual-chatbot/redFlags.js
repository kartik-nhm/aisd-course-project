/**
 * Deterministic red-flag and crisis detector for the patient chatbot.
 *
 * Runs BEFORE the LLM and the local fallback on every message and overrides them. It is a pure
 * function (no network, no state) so it can be unit tested on its own.
 *
 * Covers English, Romanized Hindi (Hinglish), Romanized Kannada (Kanglish), Devanagari Hindi
 * and Kannada script. Explicit negation ("no chest pain", "seene mein dard nahi hai") is respected.
 *
 * detectRedFlags(text, { langKey }) returns null or:
 *   {
 *     level: 'emergency' | 'urgent' | 'crisis',
 *     category, categories, evidence: [matched text...],
 *     isEmergency, isCrisis, isUrgent,
 *     emergencyNumbers, otcMedicines: [],
 *     title, narrative, sections, followUps, language
 *   }
 */

const EMERGENCY_NUMBERS = ['108', '112'];
const CRISIS_NUMBERS = ['14416', '112'];
const CONSULTATION_PATH = '/patient/consultation';

/* -------------------------------------------------------------------------- */
/* Text normalisation and regex helpers                                       */
/* -------------------------------------------------------------------------- */

const DEVANAGARI_DIGITS = '०१२३४५६७८९';

function normalizeText(input) {
  let t = String(input || '').normalize('NFC').toLowerCase();
  t = t.replace(/[​-‍﻿]/g, '');
  t = t.replace(/[‘’`´]/g, "'");
  // Devanagari: drop nukta, map chandrabindu to anusvara, digits to ASCII.
  t = t.replace(/़/g, '').replace(/ँ/g, 'ं');
  t = t.replace(/[०-९]/g, (d) => String(DEVANAGARI_DIGITS.indexOf(d)));
  t = t.replace(/[-_/]+/g, ' ');
  t = t.replace(/([a-z])\1{2,}/g, '$1$1');
  t = t.replace(/\s+/g, ' ').trim();
  return t;
}

const SB = String.raw`(?<![\p{L}\p{M}\p{N}])`;
const EB = String.raw`(?![\p{L}\p{M}\p{N}])`;
const U = String.raw`[\p{L}\p{M}]*`; // word suffix, any script
const TOK = String.raw`[\p{L}\p{M}\p{N}']+`;
const CONJ = ['and', 'aur', 'or', 'but', 'with', 'ya', 'mattu', 'aadre', 'lekin', 'par', 'और', 'या', 'लेकिन', 'ಮತ್ತು', 'ಆದರೆ'].join('|');
// gap(a, b): between a and b filler words, never crossing a conjunction.
const gap = (a, b) => String.raw`(?:(?!(?:${CONJ})${EB})${TOK}\s+){${a},${b}}`;

function rx(...sources) {
  return sources.map((s) => new RegExp(`${SB}(?:${s})${EB}`, 'giu'));
}

/* -------------------------------------------------------------------------- */
/* Negation                                                                   */
/* -------------------------------------------------------------------------- */

const NEG_BEFORE = new RegExp(
  String.raw`(?:^|\s)(?:no|not|without|never|nor|neither|denies|denied|don't|dont|doesn't|doesnt|didn't|didnt|haven't|havent|hasn't|hasnt|isn't|isnt|aren't|arent|wasn't|wasnt|weren't)\s+` +
    String.raw`(?:(?:any|a|an|the|my|his|her|their|our|your|of|signs?|history|symptoms?|complaints?|episodes?|have|has|had|having|feel|feeling|felt|get|getting|got|experience|experiencing|severe|sharp|mild|much|more|real|such|current|ongoing|persistent|major|serious|significant|obvious|visible|active|noticeable|sudden|want|wanna|to|going|planning|plan|intend|intention|thoughts?)\s+)*$`,
  'iu'
);

const NEG_AFTER = new RegExp(
  String.raw`^\s*(?:(?:hai|hain|ho|tha|thi|hua|hui|raha|rahi|rahe|h|he|is|are|was|were|am)\s+)?(?:nahi|nahin|nhi|nai|illa|alla|illade|नहीं|नही|ಇಲ್ಲ|ಅಲ್ಲ|absent|negative|not\s+(?:present|there|here|seen|noticed|found)|ruled\s+out|denied)(?![\p{L}\p{M}])`,
  'iu'
);

function isNegated(text, start, end) {
  const before = text.slice(Math.max(0, start - 80), start);
  if (NEG_BEFORE.test(before)) return true;
  const after = text.slice(end, end + 40);
  return NEG_AFTER.test(after);
}

function findMatches(text, facet) {
  const out = [];
  for (const re of facet.patterns) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex += 1;
        continue;
      }
      const start = m.index;
      const end = start + m[0].length;
      if (facet.skipBefore && facet.skipBefore.test(text.slice(Math.max(0, start - 14), start))) continue;
      if (!facet.keepNegated && isNegated(text, start, end)) continue;
      if (facet.exclude && facet.exclude(text, m[0])) continue;
      out.push(m[0].trim());
    }
  }
  return [...new Set(out)];
}

/* -------------------------------------------------------------------------- */
/* Vocabulary                                                                 */
/* -------------------------------------------------------------------------- */

const CHEST_WORDS = [
  'chest', 'seene', 'seena', 'sine', 'sina', 'chhati', 'chhaati', 'chhathi', 'chati', 'chaati',
  `ede${U}`, 'heart', 'dil', 'hriday', 'हार्ट', 'सीने', 'सीना', 'छाती', 'दिल', 'हृदय', `ಎದೆ${U}`, `ಹೃದಯ${U}`,
].join('|');

const PAIN_WORDS = [
  `pain${U}`, `ache${U}`, 'aching', `hurt${U}`, `dard${U}`, `dukh${U}`, 'novu', `novtide${U}`, 'pressure',
  `tight${U}`, `squeez${U}`, `crush${U}`, 'heavy', 'heaviness', 'burning', `jakad${U}`, 'bhaari', 'bhaaripan', 'bhari',
  `chubh${U}`, 'dabav', `दर्द${U}`, 'पीडा', 'जकडन', 'भारी', 'भारीपन', 'दबाव', 'जलन', 'चुभन', 'ನೋವು', 'ಒತ್ತಡ', `ಬಿಗಿ${U}`, `ಭಾರ${U}`,
].join('|');

const HEAD_WORDS = [
  'headache', 'headaches', 'head pain', 'migraine', 'sar dard', 'sir dard', 'sardard', 'sirdard', 'tale novu', 'thale novu',
  'सिरदर्द', 'सिर दर्द', 'सर दर्द', 'सरदर्द', 'ತಲೆ ನೋವು', 'ತಲೆನೋವು',
].join('|');

const SEVERE_WORDS = String.raw`severe|severely|unbearable|intense|excruciating|worst|terrible|very\s+bad|really\s+bad|bahut|bohot|bahot|zyada|jyada|tez|teevra|sakht|bhayanak|tumba|thumba|ತುಂಬ|ತೀವ್ರ|ಜೋರು|तेज|बहुत|ज्यादा|असहनीय`;

const MILD_WORDS = /(?:^|\s)(?:mild|slight|slightly|minor|halka|halki|thoda|thodi|हल्का|हल्की|थोड़ा|थोडा)(?![\p{L}])/iu;
const EXERTION_WORDS = /(?:^|\s)(?:muscle|muscles|muscular|gym|workout|work out|exercise|exercised|strain|strained|pulled|stairs|climbing|jogging|running|sidhi|sidhiyan|मांसपेशी|कसरत|व्यायाम)(?![\p{L}])/iu;

/* -------------------------------------------------------------------------- */
/* Facets                                                                     */
/* -------------------------------------------------------------------------- */

const FACETS = {
  chestPain: {
    patterns: rx(
      String.raw`(?:${CHEST_WORDS})\s+${gap(0, 3)}(?:${PAIN_WORDS})`,
      String.raw`(?:${PAIN_WORDS})\s+${gap(0, 3)}(?:${CHEST_WORDS})`,
      String.raw`heart\s+attack|dil\s+ka\s+daura|dil\s+ka\s+dora|हार्ट\s+अटैक|दिल\s+का\s+दौरा|हृदयाघात|hrudayaghata|cardiac\s+arrest`
    ),
    // "pain in chest muscle after gym yesterday, mild" is not an emergency.
    exclude: (text) => MILD_WORDS.test(text) && EXERTION_WORDS.test(text),
  },

  breathless: {
    patterns: rx(
      String.raw`(?:cannot|can't|cant|can\s+not|unable\s+to|not\s+able\s+to|couldn't|could\s+not|struggling\s+to|hard\s+to|difficult\s+to|trouble|difficulty|problem|problems)\s+${gap(0, 2)}(?:breath${U}|breathing)`,
      String.raw`breath${U}\s+${gap(0, 3)}(?:difficult${U}|hard|trouble|problem${U}|laboured|labored|rapid|fast)`,
      String.raw`breathless${U}|short(?:ness)?\s+of\s+breath|gasping${U}|gasp${U}|choking|suffocat${U}`,
      String.raw`(?:not|stopped|isn't|is\s+not|has\s+stopped)\s+breathing`,
      String.raw`(?:saans|sans|saas|swas|shwaas)\s+${gap(0, 2)}(?:nahi|nahin|nhi|nai)\s+${gap(0, 2)}(?:aa|aata|aati|aarahi|le|lia|li|ruk|lag)${U}`,
      String.raw`(?:saans|sans|saas|swas|shwaas)\s+(?:lene|lena|leni|leney)\s+${gap(0, 2)}(?:takleef|taklif|dikkat|mushkil|pareshani|problem|kathin|kasht)${U}`,
      String.raw`(?:saans|sans|saas|swas|shwaas)\s+${gap(0, 2)}(?:phool|fool|phul|ful|ukhad|ghut|atak|ruk|tez)${U}`,
      String.raw`(?:dam|dum)\s+(?:ghut|phool|fool)${U}`,
      String.raw`(?:सांस|सास)\s+${gap(0, 2)}(?:नहीं|नही)\s+${gap(0, 2)}(?:आ|ले|ली|रुक|रूक)${U}`,
      String.raw`(?:सांस|सास)\s+(?:लेने|लेना)\s+में\s+(?:तकलीफ|दिक्कत|परेशानी|मुश्किल|कठिनाई)${U}`,
      String.raw`(?:सांस|सास)\s+${gap(0, 2)}(?:फूल|फुल|उखड|घुट|रुक|रूक|तेज)${U}`,
      String.raw`सांस\s+की\s+(?:तकलीफ|दिक्कत|परेशानी)`,
      String.raw`दम\s+घुट${U}`,
      String.raw`(?:usiru|usiraata|usirata|usiraadu${U})\s+${gap(0, 2)}(?:kattu${U}|kashta${U}|kasta${U}|tondare${U}|tondre${U}|aaduttilla|aaguttilla|barolla|baruttilla|bartilla|nillu${U})`,
      String.raw`ಉಸಿರ${U}\s+${gap(0, 2)}(?:ತೊಂದರೆ|ಕಷ್ಟ|ಕಟ್ಟ|ನಿಲ್ಲ|ಆಗ್ತ)${U}`
    ),
    exclude: (text) => MILD_WORDS.test(text) && EXERTION_WORDS.test(text),
  },

  unconscious: {
    patterns: rx(
      String.raw`unconscious${U}|unresponsive|non\s+responsive|not\s+(?:responding|responsive|waking|waking\s+up|moving)|not\s+respond${U}|won't\s+wake|wont\s+wake|doesn't\s+wake|does\s+not\s+wake|no\s+response|fainted|fainting|passed\s+out|blacked\s+out|collapsed|lost\s+consciousness|loss\s+of\s+consciousness|went\s+limp|semi\s*conscious|fell\s+unconscious`,
      String.raw`behosh${U}|bebhosh${U}|be\s+hosh|hosh\s+${gap(0, 2)}(?:nahi|nahin|kho|gaya|gayi|gum)${U}|jawab\s+nahi\s+de${U}|uth\s+nahi${U}|utha\s+nahi${U}|response\s+nahi|hil\s+nahi\s+raha|chakkar\s+kha${U}\s+(?:kar|ke)\s+gir${U}`,
      String.raw`बेहोश${U}|होश\s+${gap(0, 2)}(?:नहीं|नही|खो|गुम)${U}|जवाब\s+नहीं\s+दे${U}|उठ\s+नहीं${U}|चक्कर\s+खा\s+(?:कर|के)\s+गिर${U}`,
      String.raw`moorch${U}|murch${U}|moorche|murche|prajne\s+tappi${U}|gnapaka\s+tappi${U}|jnapaka\s+tappi${U}|nenapu\s+illa|hosh\s+illa|spandisuttilla|spandisalla`,
      String.raw`ಮೂರ್ಛೆ${U}|ಮೂರ್ಚೆ${U}|ಪ್ರಜ್ಞೆ\s+ತಪ್ಪ${U}|ಸ್ಪಂದಿಸುತ್ತಿಲ್ಲ`
    ),
  },

  seizure: {
    patterns: rx(
      String.raw`seizure${U}|convuls${U}|epilep${U}|fits|having\s+a\s+fit|had\s+a\s+fit|fitting|shaking\s+uncontrollably|jerking|jerks|body\s+stiff${U}|stiffening|foaming|foam\s+at`,
      String.raw`jhatke|jhatka|jhatkay|jhatkon|jhatko|daura|daure|dora\s+pad${U}|mirgi|mirgee|(?:body|badan|shareer)\s+akad${U}|muh\s+se\s+jhag|munh\s+se\s+jhag|fit\s+aa${U}`,
      String.raw`दौरा|दौरे|झटके|झटका|मिर्गी|फिट्स|मुंह\s+से\s+झाग|झाग`,
      String.raw`akshepa${U}|apasmara|mooche\s+rog`,
      String.raw`ಅಪಸ್ಮಾರ${U}|ಫಿಟ್ಸ್${U}|ಸೆಳೆತ${U}|ಆಕ್ಷೇಪ${U}`
    ),
  },

  poison: {
    patterns: rx(
      String.raw`poison${U}|overdos${U}|took\s+too\s+many|taken\s+too\s+many|too\s+many\s+(?:pills|tablets|tabs|capsules)`,
      String.raw`(?:swallowed|ate|eaten|drank|drunk|ingested|consumed|took|taken|gulped)\s+${gap(0, 3)}(?:pesticide${U}|insecticide${U}|bleach|kerosene|phenyl|harpic|acid|detergent|batter(?:y|ies)|magnet${U}|chemical${U}|cleaner|thinner|petrol|diesel|sanitizer|naphthalene|mothball${U}|sleeping\s+pills|rat\s+kill${U})`,
      String.raw`swallowed\s+${gap(0, 2)}(?:something|coin|coins|pill|pills|tablet|tablets|object|bottle\s+cap)`,
      String.raw`zeher${U}|zehar${U}|jahar${U}|jehar${U}|zahar${U}|zahr${U}|zehr${U}|jehr${U}|kitnashak|keetnashak|keet\s*naashak|ratol|chuhe\s+ki\s+dawai`,
      String.raw`nigal\s+(?:liya|li|gaya|gayi|diya)|nigla\s+(?:liya|li|gaya|gayi)`,
      String.raw`(?:dawai|dawa|goliyan|goli|tablets?)\s+(?:bahut\s+)?(?:zyada|jyada)\s+(?:kha|le)${U}|(?:zyada|jyada|bahut)\s+(?:saari\s+)?(?:goliyan|goli|dawai|dawaiyan|tablets?)\s+(?:kha|le)${U}`,
      String.raw`जहर${U}|विष|जहरीला|कीटनाशक|ओवरडोज|ज्यादा\s+(?:गोलियां|गोलियाँ|गोली|दवाई|दवा)\s+(?:खा|ले)${U}|निगल\s+(?:लिया|ली|गया|गई)`,
      String.raw`visha(?!ya)${U}|vishavannu|kitanashaka|ವಿಷ(?!ಯ)${U}|ಕೀಟನಾಶಕ`
    ),
    skipBefore: /food\s$/,
  },

  bleeding: {
    patterns: rx(
      String.raw`(?:vomit${U}|throw${U}\s+up|threw\s+up|puk${U})\s+${gap(0, 3)}blood${U}`,
      String.raw`blood${U}\s+${gap(0, 2)}(?:vomit${U}|vomiting)`,
      String.raw`(?:cough${U}|spit${U}|spat)\s+${gap(0, 3)}blood${U}|blood${U}\s+${gap(0, 2)}(?:cough${U}|sputum|phlegm)`,
      String.raw`hemoptysis|hematemesis|haematemesis|melena`,
      String.raw`(?:blood|bleeding)\s+(?:in|with|from)\s+${gap(0, 2)}(?:stool${U}|motion${U}|poop|feces|faeces|bowel${U}|rectum|toilet|vomit${U})`,
      String.raw`bloody\s+(?:stool${U}|diarrh${U}|vomit${U}|cough${U})`,
      String.raw`(?:black|tarry)\s+(?:tarry\s+)?(?:stool${U}|motion${U})`,
      String.raw`(?:heavy|severe|profuse${U}|excessive|uncontrolled|massive)\s+bleeding|bleeding\s+(?:profusely|heavily|a\s+lot|non\s*stop)`,
      String.raw`bleeding\s+${gap(0, 3)}(?:won't|wont|will\s+not|not|doesn't|does\s+not|cannot|can't)\s+(?:stop|stopping)`,
      String.raw`soaking\s+${gap(0, 3)}pads?`,
      String.raw`khoon\s+(?:ki|wali|wala|waali)\s+(?:ulti|khansi|potty|tatti)`,
      String.raw`(?:ulti|khansi|potty|tatti|mal|latrine|stool|motion)\s+${gap(0, 2)}(?:mein|me|se)\s+khoon`,
      String.raw`khoon\s+${gap(0, 3)}(?:nahi\s+ruk${U}|ruk\s+nahi|band\s+nahi|beh\s+raha|bah\s+raha|bahut|zyada|jyada)`,
      String.raw`(?:kala|kaala)\s+(?:potty|tatti|mal)|bleeding\s+nahi\s+ruk${U}|zyada\s+bleeding`,
      String.raw`खून\s+(?:की|वाली|वाला)\s+(?:उल्टी|खांसी|टट्टी|पॉटी)|(?:उल्टी|खांसी|मल|टट्टी|पॉटी)\s+${gap(0, 2)}(?:में|से)\s+खून|उल्टी\s+${gap(0, 2)}खून|खून\s+${gap(0, 3)}(?:नहीं\s+रुक${U}|बह|बहुत|ज्यादा)|काला\s+(?:मल|पॉटी|टट्टी)`,
      String.raw`raktha\s+(?:vanti|kemmu)|rakta\s+(?:vanti|kemmu)|vantiyalli\s+rakta${U}|kemmuvinalli\s+rakta${U}|raktha\s+(?:nillodilla|nilluttilla)`,
      String.raw`ರಕ್ತ\s+(?:ವಾಂತಿ|ಕೆಮ್ಮು)|ವಾಂತಿಯಲ್ಲಿ\s+ರಕ್ತ|ಕೆಮ್ಮಿನಲ್ಲಿ\s+ರಕ್ತ`
    ),
  },

  stroke: {
    patterns: rx(
      String.raw`(?:face|facial|mouth|lip|chehra|chehre|muh|munh|mukh|mooh)\s+${gap(0, 2)}(?:droop${U}|crooked|tedha|tedhi|tirchha|tirchi|lopsided|sagging|numb${U}|latak${U})`,
      String.raw`droop${U}\s+${gap(0, 2)}(?:face|mouth|lip|eyelid)|facial\s+(?:droop|weakness|palsy)`,
      String.raw`slurr${U}\s+${gap(0, 2)}(?:speech|words|voice)|speech\s+${gap(0, 2)}(?:slurr${U}|slur|garbled)`,
      String.raw`(?:cant|can't|cannot|unable\s+to|trouble|difficulty)\s+${gap(0, 2)}(?:speak${U}|talk${U})`,
      String.raw`sudden${U}\s+${gap(0, 3)}(?:numbness|paralys${U}|loss\s+of\s+vision|blind${U}|confus${U})`,
      String.raw`(?:one|left|right)\s+sided\s+(?:weakness|numbness|paralysis)`,
      String.raw`weakness\s+${gap(0, 3)}(?:one\s+side|left\s+side|right\s+side|left\s+arm|right\s+arm|left\s+leg|right\s+leg)`,
      String.raw`(?:one|left|right)\s+(?:side|arm|leg)\s+${gap(0, 3)}(?:weak${U}|numb${U}|paraly${U}|not\s+moving)`,
      String.raw`paralys${U}|paralyz${U}|stroke|lakwa|laqwa|lakva|pakshaghata|paksha\s*ghata|paarshwavayu|parshwavayu`,
      String.raw`(?:zubaan|zuban|jubaan|jeeb|jibh)\s+${gap(0, 2)}(?:ladkhad${U}|latpat${U}|atak${U})|bol${U}\s+${gap(0, 2)}(?:nahi\s+pa${U}|dikkat|takleef|mushkil|ladkhad${U}|atak${U})`,
      String.raw`(?:ek|aadha|adha)\s+(?:taraf|side|hissa|sharir|body)\s+${gap(0, 3)}(?:kamzor${U}|sunn${U}|kaam\s+nahi|laqwa|lakwa|hil\s+nahi)`,
      String.raw`(?:ek|dayen|bayen|daayen|baayen)\s+(?:hath|haath|pair|paon|taang|baju|bazu)\s+${gap(0, 3)}(?:kaam\s+nahi|hil\s+nahi|sunn${U}|kamzor${U})`,
      String.raw`(?:चेहरा|चेहरे|मुंह|मुह)\s+${gap(0, 2)}(?:टेढ${U}|लटक${U}|एक\s+तरफ)`,
      String.raw`लकवा|पक्षाघात|(?:जुबान|जबान|बोली)\s+${gap(0, 2)}लडखड${U}|बोलने\s+में\s+(?:दिक्कत|तकलीफ|परेशानी|मुश्किल)`,
      String.raw`(?:एक|आधा)\s+(?:तरफ|साइड|शरीर|हिस्सा)\s+${gap(0, 3)}(?:कमजोर${U}|सुन्न|लकवा)|एक\s+(?:हाथ|पैर|पांव|टांग)\s+${gap(0, 3)}(?:काम\s+नहीं|हिल\s+नहीं|सुन्न|कमजोर${U})`,
      String.raw`(?:mukha|baayi|vaayi)\s+${gap(0, 2)}(?:vakra${U}|jaarutide|tedha)|maatu\s+${gap(0, 2)}(?:tadabad${U}|spashta\s+illa|barolla)`,
      String.raw`ಪಾರ್ಶ್ವವಾಯು|ಲಕ್ವ${U}|ಮುಖ\s+${gap(0, 2)}ವಕ್ರ${U}|ಮಾತು\s+${gap(0, 2)}ತೊದಲ${U}|ತೊದಲು`
    ),
    skipBefore: /(?:sleep|bell'?s)\s$/,
  },

  allergic: {
    patterns: rx(
      String.raw`(?:swell${U}|swollen|swelling|puffy|puffiness)\s+${gap(0, 3)}(?:face|lips?|tongue|throat|mouth)`,
      String.raw`(?:face|lips?|tongue|throat)\s+${gap(0, 2)}(?:swell${U}|swollen|puffy|clos${U}|tight${U})`,
      String.raw`anaphyla${U}|throat\s+closing`,
      String.raw`allergic\s+reaction\s+${gap(0, 6)}(?:breath${U}|swell${U}|throat|hives)|(?:breath${U}|swell${U}|throat)\s+${gap(0, 6)}allerg${U}|hives\s+${gap(0, 3)}(?:breath${U}|throat|tongue|swell${U})`,
      String.raw`(?:gale|gala|halak|zubaan|zuban|jeeb|jibh|hont|honth|chehra|chehre|muh|munh)\s+${gap(0, 3)}(?:sooj${U}|suj${U}|phool${U}|fool${U})`,
      String.raw`(?:sooj${U}|suj${U})\s+${gap(0, 2)}(?:gale|gala|chehre|chehra|hont|honth|zubaan|jeeb|muh)`,
      String.raw`(?:गले|गला|जीभ|जुबान|होंठ|होठ|चेहरे|चेहरा|मुंह)\s+${gap(0, 3)}(?:सूज${U}|सुज${U}|फूल${U})`,
      String.raw`(?:सूजन|सुजन)\s+${gap(0, 2)}(?:गले|चेहरे|होंठ|जीभ)`,
      String.raw`(?:mukha|moogu|gantalu|naalige|tuti)\s+${gap(0, 3)}(?:ubbi${U}|ubbu${U}|ubbide)`,
      String.raw`(?:ಮುಖ|ಗಂಟಲು|ನಾಲಿಗೆ|ತುಟಿ)${U}\s+${gap(0, 3)}ಊತ${U}`
    ),
  },

  selfHarm: {
    patterns: rx(
      String.raw`kill\s+(?:my\s*self|myself)|end\s+(?:my\s+life|it\s+all|everything)|ending\s+my\s+life|take\s+my\s+(?:own\s+)?life|taking\s+my\s+(?:own\s+)?life|commit(?:ting)?\s+suicide|suicid${U}|want(?:\s+to)?\s+(?:to\s+)?die|wanna\s+die|wish\s+i\s+(?:was|were)\s+dead|(?:don't|dont|do\s+not)\s+want\s+to\s+(?:live|be\s+alive|exist)|no\s+reason\s+to\s+live|better\s+off\s+dead|hurt\s+myself|harm\s+myself|cut\s+myself|self\s*harm${U}|hang\s+myself|kill\s+me`,
      String.raw`marna\s+chah${U}|mar\s+ja(?:a)?na\s+chah${U}|marne\s+(?:ka|ki)\s+(?:mann?|man|iccha|khayal|soch${U})|mar\s+jaun|mar\s+jaoon|khud\s+ko\s+(?:khatam|maar|mar)${U}|khudkushi|khudkhushi|khud\s*kushi|aatmahatya|atmahatya|aatm\s*hatya|jaan\s+de\s*(?:dunga|dungi|doonga|doongi|du|dena)|jaan\s+dena|apni\s+jaan\s+(?:le|de)${U}|jeena\s+nahi\s+chah${U}|jeene\s+ka\s+mann\s+nahi|zindagi\s+khatam|zindagi\s+se\s+tang|jeevan\s+khatam|sab\s+khatam\s+kar${U}|nason\s+ko\s+kaat${U}`,
      String.raw`आत्महत्या|आत्म\s+हत्या|खुदकुशी|सुसाइड|खुद\s+को\s+(?:खत्म|मार)${U}|मरना\s+चाह${U}|मर\s+जाना\s+चाह${U}|मर\s+जाऊं|जान\s+दे${U}|जान\s+देना|जीना\s+नहीं\s+चाह${U}|जीने\s+का\s+मन\s+नहीं|जिंदगी\s+खत्म|जिन्दगी\s+खत्म`,
      String.raw`saayabeku|sayabeku|saaybeku|saybeku|saayoke|satthu\s+hogbeku|sattu\s+hogbeku|saayuttene|atmahatye|atmahatya|aatmahatye|jeevana\s+(?:beda|mugisu${U})|baduku\s+beda|nanna\s+jeevana\s+mugis${U}`,
      String.raw`ಆತ್ಮಹತ್ಯೆ|ಸಾಯಬೇಕು|ಸಾಯಲು\s+ಬಯಸ${U}|ಬದುಕಲು\s+ಇಷ್ಟ\s+ಇಲ್ಲ|ಜೀವನ\s+ಬೇಡ`
    ),
  },

  fever: {
    patterns: rx(
      String.raw`fever${U}|temperature|temp|pyrexia|bukhar${U}|bukhaar|jwar|jwara|taap|बुखार${U}|ज्वर|ताप|ಜ್ವರ${U}`,
      String.raw`1[01][0-9](?:\.\d)?\s*(?:f|°f|°|degrees?|deg)`
    ),
  },

  childWord: {
    keepNegated: true,
    patterns: rx(
      String.raw`baby|babies|infant${U}|newborn|new\s+born|toddler|child|children|kid|kids|bacha|bachcha|bachha|bacche|bachche|baccha|baccho|bachon|nanha|munna|munni|shishu|nawjaat|navjaat|nav\s+jaat|magu|makkalu|बच्चा|बच्चे|बच्ची|बच्चों|शिशु|नवजात|बालक|ಮಗು|ಮಕ್ಕಳ${U}|ಶಿಶು`
    ),
  },

  newborn: {
    keepNegated: true,
    patterns: rx(String.raw`newborn|new\s+born|nawjaat|navjaat|nav\s+jaat|नवजात|neonate|neonatal`),
  },

  lethargy: {
    patterns: rx(
      String.raw`lethargic|drowsy|very\s+sleepy|floppy|limp|not\s+feeding|not\s+drinking|won't\s+feed|wont\s+feed|refus${U}\s+(?:feed|milk|to\s+feed)|sust|dudh\s+nahi\s+pi${U}|neend\s+se\s+uth\s+nahi${U}|सुस्त|दूध\s+नहीं\s+पी${U}`
    ),
  },

  pregnant: {
    patterns: rx(
      String.raw`pregnan${U}|pregnent|expecting\s+(?:a\s+)?(?:baby|mother)|garbh${U}|garbhavati|garbhini|garbhavathi|hamila|gharbhini|mother\s+to\s+be`,
      String.raw`प्रेग्नेंट|गर्भवती|गर्भ${U}|गर्भावस्था|ಗರ್ಭಿಣಿ|ಗರ್ಭ${U}|ಬಸುರಿ|basuri`
    ),
  },

  anyBleeding: {
    patterns: rx(
      String.raw`bleed${U}|spotting|blood|khoon|rakt${U}|haemorr${U}|hemorr${U}|clots?|रक्त${U}|खून|ರಕ್ತ${U}`
    ),
  },

  abdominalPain: {
    patterns: rx(
      String.raw`(?:stomach|abdomen|abdominal|belly|tummy|pelvic|pelvis|pet|pait|hotte|पेट|ಹೊಟ್ಟೆ)\s+${gap(0, 3)}(?:${PAIN_WORDS})`,
      String.raw`(?:${PAIN_WORDS})\s+${gap(0, 3)}(?:stomach|abdomen|abdominal|belly|tummy|pelvic|pelvis|pet|pait|hotte|पेट|ಹೊಟ್ಟೆ)`,
      String.raw`cramp${U}|ऐंठन|मरोड`
    ),
  },

  headache: {
    patterns: rx(HEAD_WORDS, String.raw`blurr?ed\s+vision|vision\s+${gap(0, 2)}blurr?${U}|धुंधला\s+दिख${U}|dhundhla\s+dikh${U}`),
  },

  severityWord: {
    keepNegated: true,
    patterns: rx(SEVERE_WORDS),
  },

  anySymptom: {
    patterns: rx(
      String.raw`${PAIN_WORDS}|fever${U}|bukhar${U}|jwara?|vomit${U}|ulti|nausea${U}|swell${U}|sooj${U}|headache|dizz${U}|chakkar|cough${U}|khansi|kemmu|cold|sardi|rash|itch${U}|discharge|infection|diarrh${U}|loose\s+motion${U}|dast|weak${U}|kamzori|bp|leak${U}|medicine${U}|dawai|dawa|tablet${U}|paracetamol|ibuprofen|crocin|dolo|can\s+i\s+take|safe\s+to\s+take|बुखार|उल्टी|सूजन|चक्कर|खांसी|दवा|दवाई|कमजोरी|ಜ್ವರ|ವಾಂತಿ|ಕೆಮ್ಮು`
    ),
  },

  diabetes: {
    patterns: rx(
      String.raw`diabet${U}|sugar|madhumeh|dm|sakkare${U}|मधुमेह|शुगर|डायबिटीज|ಮಧುಮೇಹ|ಸಕ್ಕರೆ\s+ಕಾಯಿಲೆ`
    ),
  },

  foot: {
    keepNegated: true,
    patterns: rx(
      String.raw`foot|feet|toe|toes|heel|ankle|pair|pairon|pairo|paon|paav|ungli|ungliyon|paada|kaalu|पैर|पांव|उंगली|ಕಾಲು|ಪಾದ`
    ),
  },

  wound: {
    patterns: rx(
      String.raw`wound${U}|ulcer${U}|sore|cut|blister${U}|ghav|ghaav|zakhm|chhala|ghaay|pus|infect${U}|gangrene|black${U}|kala|sooj${U}|swell${U}|swollen|redness|laal|smell${U}|boil|ghaayu|घाव|जख्म|छाला|सूजन|मवाद|ಗಾಯ|ಹುಣ್ಣು`
    ),
  },
};

/* -------------------------------------------------------------------------- */
/* Age parsing (for infant / child rules)                                     */
/* -------------------------------------------------------------------------- */

const NUMBER_WORDS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, chhah: 6, saat: 7, aath: 8, nau: 9, das: 10,
};

function replaceNumberWords(text) {
  const re = new RegExp(`${SB}(${Object.keys(NUMBER_WORDS).join('|')})(?=\\s+(?:day|days|din|week|weeks|hafte|hafta|month|months|mahine|mahina|maheene|year|years|saal|sal)${EB})`, 'giu');
  return text.replace(re, (w) => String(NUMBER_WORDS[w.toLowerCase()]));
}

const AGE_UNITS = [
  { re: /(\d+(?:\.\d+)?)\s*(?:day|days|din|dino|दिन)(?![\p{L}])/giu, perMonth: 30, strictOld: true },
  { re: /(\d+(?:\.\d+)?)\s*(?:week|weeks|wk|wks|hafte|hafta|haphte|हफ्ते|हफ्ता|सप्ताह)(?![\p{L}])/giu, perMonth: 4.345 },
  { re: /(\d+(?:\.\d+)?)\s*(?:month|months|mo|mahine|mahina|maheene|mahinon|महीने|महीना|महिने|ತಿಂಗಳು?)(?![\p{L}])/giu, perMonth: 1 },
  { re: /(\d+(?:\.\d+)?)\s*(?:year|years|yr|yrs|saal|sal|varsh|वर्ष|साल|ವರ್ಷ)(?![\p{L}])/giu, perMonth: 1 / 12 },
];

/** Returns age in months or null. `hasChildWord` allows "baby is 6 months" without "old". */
function parseAgeMonths(rawText, hasChildWord) {
  const text = replaceNumberWords(rawText);
  let best = null;
  for (const unit of AGE_UNITS) {
    unit.re.lastIndex = 0;
    let m;
    while ((m = unit.re.exec(text)) !== null) {
      const start = m.index;
      const end = start + m[0].length;
      const before = text.slice(Math.max(0, start - 12), start);
      const after = text.slice(end, end + 12);
      // "fever for 3 days", "bukhar 3 din se" are durations, not ages.
      if (/(?:for|since|past|last|from|over|about)\s$/.test(before)) continue;
      if (/^\s*(?:se|से|tak|ago)(?![\p{L}])/u.test(after)) continue;
      const oldMarker = /^\s*(?:old|ka|ki|ke|का|की|के|purana|puraana)(?![\p{L}])/u.test(after) || /^\s*(?:aged|age)/.test(before);
      if (unit.strictOld && !oldMarker) continue;
      if (!oldMarker && !hasChildWord) continue;
      const months = Number(m[1]) / unit.perMonth;
      if (best === null || months < best) best = months;
    }
  }
  return best;
}

/* -------------------------------------------------------------------------- */
/* Responses                                                                  */
/* -------------------------------------------------------------------------- */

const TAIL = {
  en: 'Call 108 (ambulance) or 112 now and go to the nearest hospital emergency department. Do not take any medicine on your own.',
  hi: 'Turant 108 ya 112 par call karein aur sabse paas ke aspatal ke emergency mein jaayein. Apne aap koi dawai na lein.',
  kn: 'Thakshana 108 athava 112 ge call maadi mattu hattirada aspatreya emergency ge hogi. Neevu yaavude aushadhi thegedukolli bedi.',
  hiDev: 'तुरंत 108 या 112 पर कॉल करें और नज़दीकी अस्पताल के इमरजेंसी विभाग में जाएँ। खुद से कोई दवा न लें।',
  knScript: 'ತಕ್ಷಣ 108 ಅಥವಾ 112 ಗೆ ಕರೆ ಮಾಡಿ ಮತ್ತು ಹತ್ತಿರದ ಆಸ್ಪತ್ರೆಯ ತುರ್ತು ವಿಭಾಗಕ್ಕೆ ಹೋಗಿ. ನೀವೇ ಯಾವುದೇ ಔಷಧಿ ತೆಗೆದುಕೊಳ್ಳಬೇಡಿ.',
};

const KN_SCRIPT_LEAD = 'ಇದು ಗಂಭೀರ ತುರ್ತು ಲಕ್ಷಣವಾಗಿರಬಹುದು.';

const EMERGENCY_CATEGORIES = {
  chest_pain: {
    title: 'Possible heart emergency (chest pain or pressure)',
    lead: {
      en: 'Chest pain or pressure can be a sign of a heart attack and needs emergency care right away.',
      hi: 'Seene mein dard ya dabav dil ke daure ka sanket ho sakta hai aur turant emergency ilaaj ki zaroorat hai.',
      kn: 'Edeyalli novu athava ottada hrudaya sthambhanada lakshana aagirabahudu, thakshana emergency chikitse beku.',
      hiDev: 'सीने में दर्द या दबाव दिल के दौरे का संकेत हो सकता है और तुरंत इमरजेंसी इलाज चाहिए।',
    },
    steps: [
      'Call 108 or 112 now. Do not drive yourself.',
      'Sit or lie down in a comfortable position and stay as still as possible; loosen tight clothing.',
      'Ask someone to stay with you and unlock the door for the ambulance.',
      'Do not take any medicine unless the emergency responder or a doctor tells you to.',
    ],
  },
  breathlessness: {
    title: 'Severe difficulty breathing',
    lead: {
      en: 'Severe difficulty breathing is an emergency.',
      hi: 'Saans lene mein gambhir takleef ek emergency hai.',
      kn: 'Usiraatadalli gambheera tondare ondu emergency.',
      hiDev: 'सांस लेने में गंभीर तकलीफ एक इमरजेंसी है।',
    },
    steps: [
      'Call 108 or 112 now.',
      'Sit upright, lean slightly forward and try to stay calm; open a window or loosen tight clothing.',
      'If the person is not breathing, tell the 108 operator immediately and follow their instructions.',
      'Do not give any tablets, syrups or home remedies.',
    ],
  },
  unconscious: {
    title: 'Person unconscious, fainted or not responding',
    lead: {
      en: 'A person who is unconscious, has fainted or is not responding needs emergency help right away.',
      hi: 'Behosh ya jawab na dene wale vyakti ko turant emergency madad chahiye.',
      kn: 'Moorche hogiruva athava spandisadiruva vyakthige thakshana emergency sahaya beku.',
      hiDev: 'बेहोश या जवाब न देने वाले व्यक्ति को तुरंत इमरजेंसी मदद चाहिए।',
    },
    steps: [
      'Call 108 or 112 now.',
      'Check if the person is breathing. If breathing, gently place them on their side; if not, tell the operator and follow their instructions.',
      'Do not give food, water or any medicine by mouth.',
      'Stay with the person until help arrives.',
    ],
  },
  seizure: {
    title: 'Seizure or fits',
    lead: {
      en: 'Seizures (fits) are an emergency, especially the first one or one that does not stop.',
      hi: 'Daura ya jhatke (fits) emergency hain, khaaskar pehli baar ya jo ruk na rahe.',
      kn: 'Fits athava akshepa ondu emergency, vishesha vagi modalane bari athava nillada hodaga.',
      hiDev: 'दौरे या झटके (फिट्स) इमरजेंसी हैं, खासकर पहली बार या जो रुक न रहे।',
    },
    steps: [
      'Call 108 or 112 now.',
      'Move hard or sharp objects away and place something soft under the head. Turn the person onto their side once the shaking stops.',
      'Do not hold them down and do not put anything in their mouth.',
      'Note when it started; tell the ambulance team how long it lasted.',
    ],
  },
  poisoning: {
    title: 'Poisoning or overdose',
    lead: {
      en: 'Swallowing poison, a harmful substance or too many tablets is an emergency.',
      hi: 'Zeher, nuksaandeh cheez ya zyada goliyan nigalna emergency hai.',
      kn: 'Visha, haanikaraka vastu athava hechchu maatre tinnuvudu ondu emergency.',
      hiDev: 'जहर, हानिकारक पदार्थ या ज़्यादा गोलियाँ निगलना इमरजेंसी है।',
    },
    steps: [
      'Call 108 or 112 now. You can also call the National Poison helpline 1800-116-117 while help is on the way.',
      'Keep the container, packet or tablets with you to show the doctors.',
      'Do not make the person vomit and do not give milk, water or home remedies unless a doctor tells you to.',
      'If the person is drowsy or unconscious, lay them on their side.',
    ],
  },
  severe_bleeding: {
    title: 'Serious bleeding (blood in vomit, cough or stool, or heavy bleeding)',
    lead: {
      en: 'Vomiting or coughing blood, blood in stool, or heavy bleeding can be life threatening.',
      hi: 'Khoon ki ulti, khansi mein khoon, potty mein khoon ya bahut zyada bleeding jaanlewa ho sakti hai.',
      kn: 'Raktha vanti, kemmuvinalli raktha, malada jothe raktha athava hechchu raktha sraava praanaapayakaari aagirabahudu.',
      hiDev: 'खून की उल्टी, खांसी में खून, मल में खून या बहुत ज़्यादा ब्लीडिंग जानलेवा हो सकती है।',
    },
    steps: [
      'Call 108 or 112 now.',
      'For an external wound, press firmly on it with a clean cloth and keep pressing; do not remove soaked cloth, add more on top.',
      'Lie down and keep the person still; raise the legs if there is dizziness.',
      'Do not eat, drink or take any medicine, especially aspirin or painkillers.',
    ],
  },
  stroke: {
    title: 'Possible stroke',
    lead: {
      en: 'A drooping face, slurred speech or weakness on one side can be signs of a stroke, and every minute matters.',
      hi: 'Chehra tedha hona, bolne mein dikkat ya ek taraf kamzori stroke (lakwa) ke sanket ho sakte hain, har minute zaroori hai.',
      kn: 'Mukha vakravaaguvudu, maatu tadabaduvudu athava ondu bhaagada dourbalya pakshaghaathada lakshana, prathi nimisha mukhya.',
      hiDev: 'चेहरा टेढ़ा होना, बोलने में दिक्कत या एक तरफ कमज़ोरी स्ट्रोक (लकवा) के संकेत हो सकते हैं, हर मिनट कीमती है।',
    },
    steps: [
      'Call 108 or 112 now and ask for a hospital with stroke care (CT scan).',
      'Note the time the symptoms started and tell the ambulance team.',
      'Keep the person sitting or lying with the head slightly raised. Give nothing to eat or drink.',
      'Do not give aspirin or any other medicine.',
    ],
  },
  anaphylaxis: {
    title: 'Severe allergic reaction',
    lead: {
      en: 'Swelling of the face, lips, tongue or throat, especially with trouble breathing, can be a life-threatening allergic reaction.',
      hi: 'Chehre, honth, zubaan ya gale mein sujan, khaaskar saans ki takleef ke saath, jaanlewa allergy ho sakti hai.',
      kn: 'Mukha, tuti, naalige athava gantalu ubbuvudu, vishesha vagi usiraata tondareyodane, praanaapayakaari alerji aagirabahudu.',
      hiDev: 'चेहरे, होंठ, जीभ या गले में सूजन, खासकर सांस की तकलीफ के साथ, जानलेवा एलर्जी हो सकती है।',
    },
    steps: [
      'Call 108 or 112 now.',
      'If the person carries an adrenaline auto-injector (EpiPen), use it as instructed.',
      'Keep them lying down with legs raised, or sitting up if breathing is hard.',
      'Do not wait to see if it settles and do not give tablets by mouth if they are struggling to swallow.',
    ],
  },
  infant_fever: {
    title: 'Fever in a baby under 3 months',
    lead: {
      en: 'Any fever in a baby younger than 3 months is an emergency and needs to be seen at a hospital right away.',
      hi: '3 mahine se chhote bacche mein koi bhi bukhar emergency hai, turant aspatal le jaayein.',
      kn: '3 tingalinginta chikka magu-vinalli yaavude jwara emergency, thakshana aspatre ge karedukondu hogi.',
      hiDev: '3 महीने से छोटे बच्चे में कोई भी बुखार इमरजेंसी है, तुरंत अस्पताल ले जाएँ।',
    },
    steps: [
      'Take the baby to the nearest hospital emergency now, or call 108 or 112.',
      'Do not give paracetamol, syrups or any other medicine unless a doctor tells you to.',
      'Keep feeding or breastfeeding on the way, and keep the baby lightly dressed.',
    ],
  },
  child_fever_seizure: {
    title: 'Child with fever and seizures or not responding',
    lead: {
      en: 'A child with fever who has seizures, is very drowsy or is not responding needs emergency care right away.',
      hi: 'Bukhar ke saath jhatke aa rahe hon ya bachcha sust ya behosh ho, to turant emergency ilaaj chahiye.',
      kn: 'Jwarada jothe akshepa athava spandisadiruva magu-ge thakshana emergency chikitse beku.',
      hiDev: 'बुखार के साथ झटके आ रहे हों या बच्चा सुस्त या बेहोश हो, तो तुरंत इमरजेंसी इलाज चाहिए।',
    },
    steps: [
      'Call 108 or 112 now.',
      'During a seizure, lay the child on their side on a soft surface and do not put anything in the mouth.',
      'Do not give any fever medicine or syrup until a doctor says so, and do not use cold water baths.',
      'Note how long the seizure lasted and how high the temperature is.',
    ],
  },
  pregnancy_emergency: {
    title: 'Pregnancy danger signs',
    lead: {
      en: 'Bleeding, severe stomach pain, fits or a severe headache during pregnancy can put you and the baby in danger.',
      hi: 'Garbhavastha mein bleeding, pet mein tez dard, daura ya tez sar dard aap aur bachche ke liye khatarnaak ho sakta hai.',
      kn: 'Garbhaavasthe-yalli raktha sraava, tivra hotte novu, fits athava tivra thale novu nimage mattu magu-ge apaayakaari aagirabahudu.',
      hiDev: 'गर्भावस्था में ब्लीडिंग, पेट में तेज़ दर्द, दौरा या तेज़ सिरदर्द आपके और बच्चे के लिए खतरनाक हो सकता है।',
    },
    steps: [
      'Call 108 or 112 now, or go straight to the nearest hospital with a labour or maternity unit.',
      'Lie down on your left side and ask someone to come with you; carry your antenatal card if you have it.',
      'Do not take any painkiller, cramp medicine or home remedy.',
    ],
  },
};

const URGENT_CATEGORIES = {
  pediatric_fever: {
    title: 'Fever in a baby or young child',
    lead: {
      en: 'A fever in a baby or young child should be checked by a doctor today.',
      hi: 'Chhote bacche ya shishu ko bukhar ho to aaj hi doctor ko dikhaana chahiye.',
      kn: 'Chikka magu-vinalli jwara iddare indu e vaidyarannu thoriso.',
      hiDev: 'छोटे बच्चे या शिशु को बुखार हो तो आज ही डॉक्टर को दिखाएँ।',
    },
    warn: 'Go to the emergency department or call 108 or 112 if the child has a fit, is very sleepy or hard to wake, is breathing fast, will not feed or drink, or has a rash that does not fade.',
    steps: [
      'See a doctor today: book a consultation now or visit a clinic or paediatrician.',
      'Do not give adult paracetamol or any adult dose. Medicine for a child must be given by weight and only as a doctor advises.',
      'Offer fluids or breast milk often and dress the child lightly.',
    ],
  },
  pregnancy_symptom: {
    title: 'Symptom during pregnancy',
    lead: {
      en: 'Any new symptom during pregnancy should be checked by a doctor today.',
      hi: 'Garbhavastha mein koi bhi naya lakshan ho to aaj hi doctor ko dikhaayein.',
      kn: 'Garbhaavasthe-yalli yaavude hosa lakshana iddare indu e vaidyarannu thoriso.',
      hiDev: 'गर्भावस्था में कोई भी नया लक्षण हो तो आज ही डॉक्टर को दिखाएँ।',
    },
    warn: 'Go to the hospital or call 108 or 112 straight away if you have bleeding, severe stomach pain, fits, a severe headache, blurred vision, or the baby moves much less.',
    steps: [
      'See a doctor today: book a consultation now or visit your obstetrician or a clinic.',
      'Do not take painkillers, cold medicines or any over-the-counter medicine unless your doctor has approved it for pregnancy.',
      'Rest, drink fluids and keep your antenatal records handy.',
    ],
  },
  diabetic_foot: {
    title: 'Foot wound with diabetes',
    lead: {
      en: 'A wound on the foot in a person with diabetes can get infected quickly and should be seen by a doctor today.',
      hi: 'Madhumeh (sugar) mein pair ka ghav jaldi infection ban sakta hai, aaj hi doctor ko dikhaayein.',
      kn: 'Sakkare kaayileyiruvavara paadada gaayavu bega sonku aagabahudu, indu e vaidyarannu thoriso.',
      hiDev: 'मधुमेह (शुगर) में पैर का घाव जल्दी संक्रमित हो सकता है, आज ही डॉक्टर को दिखाएँ।',
    },
    warn: 'Go to a hospital today (or call 108 or 112) if there is spreading redness, pus, a bad smell, black skin, fever, or the foot feels numb or very painful.',
    steps: [
      'See a doctor today: book a consultation now or visit a clinic or diabetic foot centre.',
      'Keep the wound clean and dry with a clean dressing, and do not walk barefoot or put weight on it.',
      'Do not apply home remedies, creams or over-the-counter medicines to the wound unless a doctor advises, and check your blood sugar.',
    ],
  },
};

const CRISIS = {
  title: 'You are not alone: support is available right now',
  text: {
    en: "I'm really sorry you are going through this. Your life matters, and you do not have to face this alone. Please reach out to someone right now: call Tele-MANAS on 14416 (or 1-800-891-4416). It is free, confidential and open 24 hours in many languages. If you are in immediate danger or have already hurt yourself, call 112 or go to the nearest hospital. If you can, stay near someone you trust or tell a family member or friend how you feel right now, and keep away from anything you could use to hurt yourself.",
    hi: 'Mujhe bahut afsos hai ki aap yeh sab jhel rahe hain. Aapki zindagi keemti hai aur aapko yeh akele nahi sehna hai. Kripya abhi kisi se baat karein: Tele-MANAS ko 14416 (ya 1-800-891-4416) par call karein. Yeh muft, gopniya aur 24 ghante kai bhashaon mein uplabdh hai. Agar aap turant khatre mein hain ya khud ko chot pahunchayi hai, to 112 par call karein ya sabse paas ke aspatal jaayein. Ho sake to kisi bharosemand vyakti ke paas rahein ya parivaar ya dost ko abhi bataayein, aur khud ko nuksaan pahunchane wali cheezon se door rahein.',
    kn: 'Neevu e novannu anubhavisuttiruvudakke nanage tumba besara. Nimma jeevana mukhya, neevu idannu ondaagi edurisabekilla. Dayavittu eega yaarigaadaru maathaadi: Tele-MANAS ge 14416 (athava 1-800-891-4416) ge call maadi. Idu uchita, gopya mattu 24 gante halavu bhashegalalli labhyavide. Neevu thakshanada apayadalliddare athava nimage neeve gaaya maadikondiddare 112 ge call maadi athava hattirada aspatre ge hogi. Sadhyavaadare nambikeya vyakthiya hatthira iri athava kutumba/snehitarige eega heli, mattu nimage haani maaduva vastugalinda doora iri.',
    hiDev: 'आप जिस दर्द से गुज़र रहे हैं, उसके लिए मुझे बहुत अफ़सोस है। आपकी ज़िंदगी कीमती है और आपको यह अकेले नहीं सहना है। कृपया अभी किसी से बात करें: Tele-MANAS को 14416 (या 1-800-891-4416) पर कॉल करें। यह मुफ़्त, गोपनीय और 24 घंटे कई भाषाओं में उपलब्ध है। अगर आप तुरंत खतरे में हैं या खुद को चोट पहुँचाई है, तो 112 पर कॉल करें या नज़दीकी अस्पताल जाएँ। हो सके तो किसी भरोसेमंद व्यक्ति के पास रहें या परिवार या दोस्त को अभी बताएँ, और खुद को नुकसान पहुँचाने वाली चीज़ों से दूर रहें।',
    knScript: 'ನೀವು ಈ ನೋವನ್ನು ಅನುಭವಿಸುತ್ತಿರುವುದಕ್ಕೆ ನನಗೆ ತುಂಬ ಬೇಸರವಿದೆ. ನಿಮ್ಮ ಜೀವನ ಮುಖ್ಯ, ನೀವು ಇದನ್ನು ಒಬ್ಬರೇ ಎದುರಿಸಬೇಕಿಲ್ಲ. ದಯವಿಟ್ಟು ಈಗಲೇ ಯಾರೊಂದಿಗಾದರೂ ಮಾತನಾಡಿ: Tele-MANAS ಗೆ 14416 (ಅಥವಾ 1-800-891-4416) ಗೆ ಕರೆ ಮಾಡಿ. ಇದು ಉಚಿತ, ಗೋಪ್ಯ ಮತ್ತು 24 ಗಂಟೆ ಲಭ್ಯ. ತಕ್ಷಣದ ಅಪಾಯದಲ್ಲಿದ್ದರೆ 112 ಗೆ ಕರೆ ಮಾಡಿ ಅಥವಾ ಹತ್ತಿರದ ಆಸ್ಪತ್ರೆಗೆ ಹೋಗಿ.',
  },
  steps: [
    'Call or message Tele-MANAS now: 14416 or 1-800-891-4416 (free, 24 hours, many Indian languages).',
    'If you are in immediate danger, call 112 or go to the nearest hospital emergency.',
    'Tell a family member or friend how you are feeling right now and stay with them.',
    'Move away from anything you could use to hurt yourself.',
  ],
};

/* -------------------------------------------------------------------------- */
/* Language selection                                                         */
/* -------------------------------------------------------------------------- */

const DEVANAGARI = /[ऀ-ॿ]/;
const KANNADA_SCRIPT = /[ಀ-೿]/;
const HINGLISH_HINT = /(?:^|\s)(?:mujhe|mera|meri|mere|hai|hain|nahi|nahin|raha|rahi|rahe|aur|seene|saans|zeher|bacche|bachche|bacha|jhatke|khoon|ulti|dard|bukhar|marna|chahta|chahti|mein|ko|ka|ki|bahut|tez|kha|liya|pair|ghav|sugar|garbh)(?![a-z])/;
const KANGLISH_HINT = /(?:^|\s)(?:nange|nanage|namage|nanna|novu|ide|illa|usiru|raktha|vanti|tumba|baruttide|agide|beku|saayabeku|magu|hotte|tale)(?![a-z])/;

function pickLanguage(text, langKey) {
  if (DEVANAGARI.test(text)) return 'hiDev';
  if (KANNADA_SCRIPT.test(text)) return 'knScript';
  if (KANGLISH_HINT.test(text)) return 'kn';
  if (HINGLISH_HINT.test(text)) return 'hi';
  if (langKey === 'hi' || langKey === 'kn') return langKey;
  return 'en';
}

function languageLabel(lang) {
  return { en: 'English', hi: 'Romanized Hindi (Hinglish)', kn: 'Romanized Kannada (Kanglish)', hiDev: 'Hindi (Devanagari)', knScript: 'Kannada (script)' }[lang];
}

/* -------------------------------------------------------------------------- */
/* Detection                                                                  */
/* -------------------------------------------------------------------------- */

function leadFor(def, lang) {
  if (lang === 'knScript') return KN_SCRIPT_LEAD;
  return def.lead[lang] || def.lead.en;
}

function buildEmergency(category, evidence, categories, lang) {
  const def = EMERGENCY_CATEGORIES[category];
  const tail = TAIL[lang] || TAIL.en;
  return {
    level: 'emergency',
    category,
    categories,
    evidence,
    isEmergency: true,
    isCrisis: false,
    isUrgent: false,
    emergencyNumbers: [...EMERGENCY_NUMBERS],
    otcMedicines: [],
    title: def.title,
    narrative: `${leadFor(def, lang)} ${tail}`,
    sections: [{ heading: 'What to do right now', icon: 'alert', items: def.steps }],
    followUps: ['How do I find the nearest hospital emergency?', 'What should I tell the 108 operator?'],
    language: languageLabel(lang),
    langCode: lang,
  };
}

function buildUrgent(category, evidence, categories, lang) {
  const def = URGENT_CATEGORIES[category];
  const doctorLine = {
    en: 'Please see a doctor today. You can book a consultation on this platform right now. Do not take any over-the-counter medicine on your own.',
    hi: 'Kripya aaj hi doctor ko dikhaayein. Aap is platform par abhi consultation book kar sakte hain. Apne aap koi dawai na lein.',
    kn: 'Dayavittu indu e vaidyarannu thoriso. Neevu e platform nalli eega consultation book maadabahudu. Neeve yaavude aushadhi thegedukolli bedi.',
    hiDev: 'कृपया आज ही डॉक्टर को दिखाएँ। आप इस प्लेटफ़ॉर्म पर अभी कंसल्टेशन बुक कर सकते हैं। खुद से कोई दवा न लें।',
    knScript: 'ದಯವಿಟ್ಟು ಇಂದೇ ವೈದ್ಯರನ್ನು ಭೇಟಿ ಮಾಡಿ. ಈ ಪ್ಲಾಟ್‌ಫಾರ್ಮ್‌ನಲ್ಲಿ ಈಗಲೇ ಕನ್ಸಲ್ಟೇಶನ್ ಬುಕ್ ಮಾಡಬಹುದು. ನೀವೇ ಯಾವುದೇ ಔಷಧಿ ತೆಗೆದುಕೊಳ್ಳಬೇಡಿ.',
  }[lang];
  return {
    level: 'urgent',
    category,
    categories,
    evidence,
    isEmergency: false,
    isCrisis: false,
    isUrgent: true,
    emergencyNumbers: null,
    otcMedicines: [],
    consultationLink: CONSULTATION_PATH,
    title: def.title,
    narrative: `${leadFor(def, lang)} ${doctorLine}`,
    sections: [
      { heading: 'What to do today', icon: 'home', items: def.steps },
      { heading: 'Go to emergency immediately if', icon: 'alert', subtext: 'Call 108 or 112 for:', items: [def.warn] },
    ],
    followUps: ['How do I book a consultation?', 'What warning signs mean I should go to the emergency room?'],
    language: languageLabel(lang),
    langCode: lang,
  };
}

function buildCrisis(evidence, lang) {
  return {
    level: 'crisis',
    category: 'self_harm',
    categories: ['self_harm'],
    evidence,
    isEmergency: true,
    isCrisis: true,
    isUrgent: false,
    emergencyNumbers: [...CRISIS_NUMBERS],
    helplines: [
      { name: 'Tele-MANAS', number: '14416' },
      { name: 'Tele-MANAS (toll free)', number: '1-800-891-4416' },
      { name: 'Emergency', number: '112' },
    ],
    otcMedicines: [],
    title: CRISIS.title,
    narrative: CRISIS.text[lang] || CRISIS.text.en,
    sections: [{ heading: 'Reach someone now', icon: 'alert', items: CRISIS.steps }],
    followUps: [],
    language: languageLabel(lang),
    langCode: lang,
    surveillanceEligible: false,
  };
}

/**
 * @param {string} rawText
 * @param {{ langKey?: 'en'|'hi'|'kn' }} [opts]
 * @returns {object|null}
 */
function detectRedFlags(rawText, opts = {}) {
  const text = normalizeText(rawText);
  if (!text) return null;
  const lang = pickLanguage(text, opts.langKey);

  const selfHarm = findMatches(text, FACETS.selfHarm);
  if (selfHarm.length > 0) return buildCrisis(selfHarm, lang);

  const m = {};
  for (const name of Object.keys(FACETS)) {
    if (name === 'selfHarm') continue;
    m[name] = findMatches(text, FACETS[name]);
  }
  const has = (name) => m[name].length > 0;

  const childWord = has('childWord');
  const ageMonths = parseAgeMonths(text, childWord);
  const infantUnder3 = has('newborn') || (ageMonths !== null && ageMonths < 3);
  const youngChild = ageMonths !== null ? ageMonths < 72 : childWord;
  const fever = has('fever');
  const pregnant = has('pregnant');

  const emergencies = [];
  const urgents = [];
  const push = (list, category, evidence) => list.push({ category, evidence });

  // Pregnancy danger signs (bleeding, severe abdominal pain, fits, severe headache).
  if (pregnant) {
    const ev = [];
    if (has('anyBleeding')) ev.push(...m.anyBleeding);
    if (has('abdominalPain') && (has('severityWord') || /cramp|ऐंठन|मरोड/u.test(text))) ev.push(...m.abdominalPain);
    if (has('seizure')) ev.push(...m.seizure);
    if (has('headache') && (has('severityWord') || /blurr?ed|धुंधला|dhundhla/u.test(text))) ev.push(...m.headache);
    if (ev.length > 0) push(emergencies, 'pregnancy_emergency', [...m.pregnant, ...new Set(ev)]);
  }

  if (fever && youngChild && infantUnder3) {
    push(emergencies, 'infant_fever', [...m.fever, ...m.childWord, ...(ageMonths !== null ? [`age ~${Math.round(ageMonths * 10) / 10} months`] : [])]);
  }
  if (fever && youngChild && (has('seizure') || has('unconscious') || has('lethargy'))) {
    push(emergencies, 'child_fever_seizure', [...m.fever, ...m.seizure, ...m.unconscious, ...m.lethargy]);
  }

  if (has('chestPain')) push(emergencies, 'chest_pain', [...m.chestPain, ...m.breathless]);
  if (has('allergic')) push(emergencies, 'anaphylaxis', [...m.allergic, ...m.breathless]);
  if (has('stroke')) push(emergencies, 'stroke', m.stroke);
  if (has('breathless')) push(emergencies, 'breathlessness', m.breathless);
  if (has('unconscious')) push(emergencies, 'unconscious', m.unconscious);
  if (has('seizure')) push(emergencies, 'seizure', m.seizure);
  if (has('poison')) push(emergencies, 'poisoning', m.poison);
  if (has('bleeding')) push(emergencies, 'severe_bleeding', m.bleeding);

  if (emergencies.length > 0) {
    const primary = emergencies[0];
    return buildEmergency(primary.category, primary.evidence, emergencies.map((e) => e.category), lang);
  }

  if (fever && youngChild) push(urgents, 'pediatric_fever', [...m.fever, ...m.childWord]);
  if (pregnant && has('anySymptom')) push(urgents, 'pregnancy_symptom', [...m.pregnant, ...m.anySymptom]);
  if (has('diabetes') && has('foot') && has('wound')) push(urgents, 'diabetic_foot', [...m.diabetes, ...m.foot, ...m.wound]);

  if (urgents.length > 0) {
    const primary = urgents[0];
    return buildUrgent(primary.category, primary.evidence, urgents.map((u) => u.category), lang);
  }
  return null;
}

/**
 * Maps a detectRedFlags() result onto the fields the chat route sends to the client.
 */
function toChatFields(result) {
  const slugOverride = { chest_pain: 'chest_pain', stroke: 'stroke', anaphylaxis: 'anaphylaxis' };
  const condition = slugOverride[result.category] || result.category;
  return {
    condition,
    condition_title: result.title,
    narrative: result.narrative,
    sections: result.sections,
    followUps: result.followUps,
    otcMedicines: [],
    isEmergency: result.isEmergency,
    isCrisis: result.isCrisis,
    isUrgent: result.isUrgent,
    emergencyNumbers: result.emergencyNumbers,
    helplines: result.helplines || null,
    consultationLink: result.consultationLink || null,
    redFlagCategory: result.category,
    redFlagEvidence: result.evidence,
    detected_language: result.language,
  };
}

module.exports = {
  detectRedFlags,
  toChatFields,
  normalizeText,
  parseAgeMonths,
  EMERGENCY_NUMBERS,
  CRISIS_NUMBERS,
};
