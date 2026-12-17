# Medical knowledge (chatbot grounding)

The chatbot quotes short passages from **MedlinePlus health topic summaries**, written by the
U.S. National Library of Medicine, and links to the full page. Works produced by the U.S. federal
government are public domain; MedlinePlus explains this at
https://medlineplus.gov/about/using/usingcontent/. Only the NLM-written topic summaries are used,
not the licensed A.D.A.M. encyclopedia content.

Search runs locally (BM25 keyword ranking), so it needs no API key, network access or Python.

## Updating the corpus

1. Download the health topic XML from https://medlineplus.gov/xml.html (unzip the compressed file).
2. Run `node scripts/build_medical_knowledge.js path/to/mplus_topics_YYYY-MM-DD.xml`.

This writes `data/medlineplus.json`. If the file is missing, the chatbot still works and simply
shows no sources.
