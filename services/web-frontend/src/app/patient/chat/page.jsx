'use client';

import React, { useState, useRef, useEffect } from 'react';
import Header from '../../../components/Header';
import {
  Send,
  Sparkles,
  MapPin,
  AlertTriangle,
  Building2,
  ArrowRight,
  Home,
  Pill,
  ShieldAlert,
  Bot,
  User,
  MessageCircle,
  RefreshCw,
  PhoneCall,
  HelpCircle,
  WifiOff,
  Stethoscope,
} from 'lucide-react';
import Link from 'next/link';
import { BACKEND_BASE_URL } from '@/lib/runtime-config';
import { useCopilot } from '@/lib/copilot-context';
import { useAuth } from '@/lib/auth-context';
import { useVacpEntity, useVacpState, useVacpAction } from '@/lib/vacp/VacpProvider';

/* ─── Tiny markdown-to-JSX renderer for inline text ─── */
function InlineText({ text }) {
  const parts = String(text || '').split(/(\*\*[^*]+\*\*)/g);
  return (
    <>
      {parts.map((part, i) => {
        if (part.startsWith('**') && part.endsWith('**')) {
          return <strong key={i} className="font-semibold text-white">{part.slice(2, -2)}</strong>;
        }
        return <span key={i}>{part}</span>;
      })}
    </>
  );
}

/* ─── Section icon resolver ─── */
function SectionIcon({ type, className }) {
  if (type === 'home') return <Home className={className} />;
  if (type === 'pill') return <Pill className={className} />;
  if (type === 'alert') return <ShieldAlert className={className} />;
  return <Sparkles className={className} />;
}

/* ─── Resilient Client-Side Clinical Fallback Synthesizer (mirrors vectorRAGEngine.js) ─── */
const EMERGENCY_CONDITIONS = new Set(['chest_pain', 'trauma_abdominal', 'stroke', 'anaphylaxis']);

function buildEmergencyRedFlags(extra = []) {
  return [
    ...extra,
    'CALL EMERGENCY SERVICES (108 / 112) IMMEDIATELY if symptoms worsen, breathing becomes difficult, or consciousness drops.',
  ];
}

function getResilientLocalAdvice(query) {
  const raw = String(query || '').trim();
  const text = raw.toLowerCase();

  // 0. Greeting
  const greetingWords = ['hello', 'hi', 'hey', 'namaste', 'namaskara', 'good morning', 'good evening', 'thanks', 'thank you'];
  const hasGreeting = greetingWords.some((g) => text === g || text.startsWith(`${g} `));
  const hasSymptoms = /(pain|dard|novu|nusatet|fever|bukhar|jwara|cough|kemmu|vomit|stomach|head|tali|thale|chhati|chest|bleed|breath|stroke|anaphylaxis|swelling)/i.test(text);
  if (hasGreeting && !hasSymptoms) {
    return {
      intent: 'greeting',
      conditionTitle: 'Clinical AI Assistant',
      conditionSlug: 'greeting',
      detectedLang: 'English',
      isVernacular: false,
      isEmergency: false,
      redFlagsPresent: false,
      answer: 'Hello! I am your Clinical Medical AI Assistant. Please describe your symptoms (including onset and severity) in English, Hinglish, or Kanglish.',
      sections: null,
      followUps: ['I have a headache and eye strain', 'Mujhe bukhar aur sar dard hai', 'Stomach ache and acid reflux', 'Nang tali nusatet'],
    };
  }

  // 1. Emergency Intercepts: Chest Pain, Stroke, Anaphylaxis, Blunt Abdominal Trauma
  const isNegatedFall = /\b(not|didn't|did not|never|no)\s+(fall|fell|falling|injury|trauma|hit|accident|slip)\b/i.test(text);
  if (!isNegatedFall && /(fall|fell|accident|injury|hit|chot|slip)/i.test(text) && /(stomach|pet|abdomen|belly|hotte)/i.test(text)) {
    return {
      intent: 'clinical_triage',
      conditionTitle: 'Blunt Abdominal Trauma & Fall-Induced Injury',
      conditionSlug: 'trauma_abdominal',
      detectedLang: 'English',
      isVernacular: false,
      isEmergency: true,
      redFlagsPresent: true,
      answer: 'Abdominal pain after a fall is a potential sign of blunt abdominal trauma or internal organ injury. Seek immediate trauma evaluation rather than digestive home care.',
      sections: [
        { heading: 'Care Guidance & Home Remedies', icon: 'home', items: ['Lie still with knees slightly bent; do NOT eat or drink heavily until evaluated.', 'Do NOT massage or press deeply on the abdomen.'] },
        { heading: 'Recommended Over-The-Counter Options', icon: 'pill', items: ['STRICTLY CONTRAINDICATED: Do NOT take Aspirin, Ibuprofen, Diclofenac, or NSAIDs — they increase internal bleeding risk.'] },
        { heading: 'Red Flag Warning Signs', icon: 'alert', subtext: 'Call 108 / 112 immediately if you observe:', items: buildEmergencyRedFlags(['Dizziness, cold clammy skin, fainting, rigid abdomen, or vomiting blood.']) },
      ],
      followUps: ['What tests check for internal bleeding after a fall?', 'Why are NSAIDs forbidden after trauma?'],
    };
  }

  if (/(chest|chhati|ede novu)/i.test(text)) {
    return {
      intent: 'clinical_triage',
      conditionTitle: 'Chest Discomfort Cardiopulmonary Triage',
      conditionSlug: 'chest_pain',
      detectedLang: text.includes('chhati') ? 'Romanized Hindi (Hinglish)' : text.includes('ede novu') ? 'Romanized Kannada (Kanglish)' : 'English',
      isVernacular: text.includes('chhati') || text.includes('ede novu'),
      isEmergency: true,
      redFlagsPresent: true,
      answer: 'Chest pain or tightness requires immediate cardiopulmonary evaluation to rule out cardiac emergencies.',
      sections: [
        { heading: 'Immediate Stabilization', icon: 'home', items: ['Stop all exertion immediately and sit upright.', 'Loosen tight clothing around neck and chest.'] },
        { heading: 'Medication Caution', icon: 'pill', items: ['Do NOT self-medicate with random painkillers until cardiac causes are ruled out.'] },
        { heading: 'Red Flag Warning Signs', icon: 'alert', subtext: 'Call 108 / 112 immediately:', items: buildEmergencyRedFlags(['Crushing chest pressure, pain radiating to arm/jaw/back, cold sweats, or breathlessness.']) },
      ],
      followUps: ['How to tell acidity from cardiac chest pain?', 'What should I do while waiting for an ambulance?'],
    };
  }

  if (/(stroke|facial droop|slurred speech|one side weak|paralysis)/i.test(text) || /(anaphylaxis|throat swelling|severe allergic|can't breathe|cannot breathe)/i.test(text)) {
    const isStroke = /(stroke|facial droop|slurred speech|one side weak|paralysis)/i.test(text);
    return {
      intent: 'clinical_triage',
      conditionTitle: isStroke ? 'Acute Neurological / Stroke Emergency' : 'Severe Allergic Reaction / Anaphylaxis',
      conditionSlug: isStroke ? 'stroke' : 'anaphylaxis',
      detectedLang: 'English',
      isVernacular: false,
      isEmergency: true,
      redFlagsPresent: true,
      answer: isStroke
        ? 'Sudden facial droop, slurred speech, or unilateral weakness are critical stroke warning signs (FAST). Every minute matters — seek emergency hospital care now.'
        : 'Throat swelling or acute breathing difficulty indicates potential anaphylaxis, a life-threatening emergency requiring immediate adrenaline/emergency support.',
      sections: [
        { heading: 'Red Flag Warning Signs', icon: 'alert', subtext: 'Emergency Action Required (108 / 112):', items: buildEmergencyRedFlags([isStroke ? 'Note exact symptom onset time for the emergency stroke team.' : 'Use prescribed epinephrine auto-injector if available and keep airway clear.']) },
      ],
      followUps: ['Call 108 / 112 Emergency Dispatch Guidance'],
    };
  }

  // 2. Clarification needed for vague / underspecified queries
  const wordCount = text.split(/\s+/).filter(Boolean).length;
  if (wordCount <= 2 && !/(fever|bukhar|jwara|cough|khansi|kemmu|headache|migraine)/i.test(text)) {
    return {
      intent: 'clarification_needed',
      conditionTitle: 'Clinical Assessment & Triage',
      conditionSlug: 'clarification_needed',
      detectedLang: 'English',
      isVernacular: false,
      isEmergency: false,
      redFlagsPresent: false,
      answer: 'To give you accurate triage guidance, could you share a bit more detail? Where is the symptom located, how long has it lasted, and do you have fever, vomiting, or breathing difficulty?',
      sections: null,
      followUps: ['I have had fever and cough for 2 days', 'I have a throbbing headache and nausea', 'Stomach pain after eating', 'No fever, just mild discomfort'],
    };
  }

  // 3. Core Outpatient Protocols (Headache, Fever, Cough, Stomach, General)
  const isHi = /(bukhar|sar|dard|khansi|pet|ulti|dast|gale)/i.test(text);
  const isKn = /(jwara|tale|tali|thale|kemmu|hotte|novu|nusatet)/i.test(text);
  const detectedLang = isKn ? 'Romanized Kannada (Kanglish)' : isHi ? 'Romanized Hindi (Hinglish)' : 'English';

  const protocols = [
    {
      match: /(head|sar|tale|tali|thale|migraine)/i,
      slug: 'headache',
      title: 'Cephalea & Tension / Migraine Headache Management',
      answer: 'Headache is commonly linked to screen strain, dehydration, sleep deficit, or migraine. Rest in a quiet, dark room and hydrate promptly.',
      home: ['Rest in a dimly lit, quiet room and drink 500ml water or ORS.', 'Apply a cool compress across temples and gently massage neck muscles.'],
      otc: ['Paracetamol 650mg with water (avoid NSAIDs on an empty stomach).'],
      flags: buildEmergencyRedFlags(['Sudden explosive thunderclap headache, stiff neck with high fever, or vision/speech changes.']),
      followUps: ['Difference between migraine and tension headache?', 'When should I consult a doctor for headache?'],
    },
    {
      match: /(fever|bukhar|jwara|chills)/i,
      slug: 'fever',
      title: 'Acute Febrile Syndrome & Pyrexia Care',
      answer: 'Fever signals an active immune response. Prioritize oral hydration (ORS, water) and safe temperature monitoring.',
      home: ['Drink 3+ liters of fluids/ORS daily and rest in a ventilated room.', 'Use tepid water sponging if temperature exceeds 101°F.'],
      otc: ['Paracetamol 650mg every 6–8 hours after food (max 3g/24h). Avoid self-prescribed antibiotics or NSAIDs if dengue is suspected.'],
      flags: buildEmergencyRedFlags(['Fever >102°F lasting >48–72 hours, rash, stiff neck, or breathlessness.']),
      followUps: ['How often can I safely take Paracetamol 650mg?', 'When does fever require blood tests?'],
    },
    {
      match: /(cough|khansi|kemmu|cold|throat|gale)/i,
      slug: 'cough',
      title: 'Upper Respiratory Tract Infection & Pharyngitis',
      answer: 'Acute cough and throat irritation are typically viral or allergic. Mucosal hydration and steam inhalation speed recovery.',
      home: ['Warm salt-water gargles 3x daily and 10-minute steam inhalation.', 'Sip warm ginger-honey water or clear broths.'],
      otc: ['Cetirizine 10mg at bedtime for allergic runny nose; Paracetamol 650mg for throat pain/fever.'],
      flags: buildEmergencyRedFlags(['Shortness of breath, noisy breathing, coughing blood, or inability to swallow fluids.']),
      followUps: ['Why are antibiotics ineffective for viral colds?', 'Remedies for dry night-time cough?'],
    },
    {
      match: /(stomach|pet|hotte|vomit|ulti|diarrhea|dast|acidity)/i,
      slug: 'stomach',
      title: 'Acute Gastrointestinal Upset & Gastroenteritis',
      answer: 'Stomach discomfort, nausea, or loose stools require gut rest and continuous oral rehydration.',
      home: ['Sip WHO-formula ORS in small frequent sips; follow bland BRAT diet.', 'Avoid spicy, oily, dairy, and caffeinated foods for 48 hours.'],
      otc: ['WHO ORS sachets; Antacid gel for burning epigastric acidity.'],
      flags: buildEmergencyRedFlags(['No urine >8 hours, bloody stools, high fever, or sharp lower-right abdominal pain.']),
      followUps: ['How to prepare ORS properly?', 'When to resume normal meals?'],
    },
  ];

  const matched = protocols.find((p) => p.match.test(text));
  if (matched) {
    return {
      intent: 'clinical_triage',
      conditionTitle: matched.title,
      conditionSlug: matched.slug,
      detectedLang,
      isVernacular: isHi || isKn,
      isEmergency: false,
      redFlagsPresent: false,
      answer: matched.answer,
      sections: [
        { heading: 'Care Guidance & Home Remedies', icon: 'home', items: matched.home },
        { heading: 'Recommended Over-The-Counter Options', icon: 'pill', items: matched.otc },
        { heading: 'Red Flag Warning Signs', icon: 'alert', subtext: 'Seek immediate clinical care if you notice:', items: matched.flags },
      ],
      followUps: matched.followUps,
    };
  }

  const cleanSnippet = raw.replace(/[?!.]/g, '').trim();
  return {
    intent: 'clinical_triage',
    conditionTitle: `Clinical Assessment for "${cleanSnippet}"`,
    conditionSlug: 'general',
    detectedLang,
    isVernacular: isHi || isKn,
    isEmergency: false,
    redFlagsPresent: false,
    answer: `Thank you for sharing your symptoms regarding "${cleanSnippet}". Please stay hydrated, monitor vitals, and book a teleconsultation if symptoms persist.`,
    sections: [
      { heading: 'Care Guidance & Home Remedies', icon: 'home', items: ['Drink 2–3L water/electrolytes daily and rest 7–8 hours.', 'Track temperature and symptom progression.'] },
      { heading: 'Red Flag Warning Signs', icon: 'alert', subtext: 'Seek urgent care (108 / 112) if you notice:', items: buildEmergencyRedFlags(['High persistent fever, severe pain, chest pressure, or confusion.']) },
    ],
    followUps: ['What additional symptoms should I watch out for?', 'When should I book a teleconsultation?'],
  };
}

/* ─── Rendered AI message card ─── */
function AssistantMessage({ message, isLatest, onSelectPrompt }) {
  const hasSections = message.sections && message.sections.length > 0;
  const isEmergencyMsg =
    Boolean(message.isEmergency) ||
    Boolean(message.redFlagsPresent) ||
    EMERGENCY_CONDITIONS.has(message.detectedCondition);
  const isClarificationMsg =
    message.intent === 'clarification_needed' ||
    message.detectedCondition === 'clarification_needed';

  return (
    <div
      className={`flex items-start gap-3 ${isLatest ? 'animate-slideIn' : ''}`}
    >
      {/* Avatar */}
      <div
        className={`w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 mt-0.5 ${
          isEmergencyMsg
            ? 'bg-rose-600/20 border-rose-500/40'
            : isClarificationMsg
            ? 'bg-amber-600/20 border-amber-500/40'
            : 'bg-blue-600/20 border-blue-500/25'
        }`}
      >
        {isEmergencyMsg ? (
          <ShieldAlert className="w-4 h-4 text-rose-400" />
        ) : isClarificationMsg ? (
          <HelpCircle className="w-4 h-4 text-amber-400" />
        ) : (
          <Bot className="w-4 h-4 text-blue-400" />
        )}
      </div>

      <div className="flex-1 min-w-0 max-w-[88%]">
        {/* Clean metadata header */}
        <div className="flex flex-wrap items-center gap-2 mb-2 text-xs">
          <span
            className={`font-semibold ${
              isEmergencyMsg ? 'text-rose-400' : isClarificationMsg ? 'text-amber-300' : 'text-blue-400'
            }`}
          >
            {isClarificationMsg
              ? 'Clinical Triage Clarification Needed'
              : message.conditionTitle || 'Clinical Assessment'}
          </span>
          {message.detectedLang && (
            <span className="text-[10px] text-slate-400 px-1.5 py-0.5 rounded bg-slate-800/80">
              {message.detectedLang}
            </span>
          )}
          {message.isOffline && (
            <span className="text-[10px] text-amber-300 px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 flex items-center gap-1">
              <WifiOff className="w-3 h-3" />
              Offline Fallback Mode
            </span>
          )}
          {message.ragTelemetry?.model && (
            <span className="text-[10px] text-purple-300 font-mono px-1.5 py-0.5 rounded bg-purple-500/10 border border-purple-500/20">
              {message.ragTelemetry.model}
            </span>
          )}
          {message.ragTelemetry?.isRagRetrieved && (
            <span className="text-[10px] text-indigo-300 px-1.5 py-0.5 rounded bg-indigo-500/10">
              RAG Verified
            </span>
          )}
        </div>

        {/* Self-harm crisis banner: caring, with helplines instead of ambulance buttons */}
        {message.isCrisis && (
          <div className="mb-3 p-3.5 rounded-xl bg-indigo-950/90 border-2 border-indigo-400 text-indigo-100 shadow-lg space-y-2.5">
            <div className="text-xs font-extrabold tracking-wide text-indigo-200 uppercase">
              You are not alone. Support is available right now
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href="tel:14416"
                className="px-3 py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-bold flex items-center gap-1.5 shadow-sm transition"
              >
                <PhoneCall className="w-3.5 h-3.5" />
                Call Tele-MANAS 14416
              </a>
              <a
                href="tel:18008914416"
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center gap-1.5 shadow-sm transition"
              >
                <PhoneCall className="w-3.5 h-3.5" />
                1-800-891-4416
              </a>
              <a
                href="tel:112"
                className="px-3 py-1.5 rounded-lg bg-rose-700 hover:bg-rose-600 text-white text-xs font-bold flex items-center gap-1.5 shadow-sm transition"
              >
                <PhoneCall className="w-3.5 h-3.5" />
                Call 112 Emergency
              </a>
            </div>
          </div>
        )}

        {/* "See a doctor today" banner for urgent but non-emergency red flags */}
        {message.isUrgent && !isEmergencyMsg && (
          <div className="mb-3 p-3.5 rounded-xl bg-amber-950/80 border-2 border-amber-500 text-amber-100 shadow-lg space-y-2.5">
            <div className="text-xs font-extrabold tracking-wide text-amber-200 uppercase">
              Please see a doctor today
            </div>
            <Link
              href="/patient/consultation"
              className="inline-flex px-3 py-1.5 rounded-lg bg-white text-amber-900 hover:bg-amber-100 text-xs font-bold items-center gap-1.5 transition"
            >
              <Stethoscope className="w-3.5 h-3.5" />
              Book a Consultation
            </Link>
          </div>
        )}

        {/* High-Contrast Crimson Emergency Intercept Banner */}
        {isEmergencyMsg && !message.isCrisis && (
          <div className="mb-3 p-3.5 rounded-xl bg-rose-950/90 border-2 border-rose-500 text-rose-100 shadow-lg space-y-2.5">
            <div className="flex items-start gap-2.5">
              <ShieldAlert className="w-5 h-5 text-rose-400 shrink-0 mt-0.5 animate-pulse" />
              <div>
                <div className="text-xs font-extrabold tracking-wide text-rose-200 uppercase">
                  Emergency Medical Warning — Immediate Clinical Attention Required
                </div>
                <p className="text-[11px] text-rose-200/90 mt-0.5 leading-relaxed">
                  High-risk red-flag symptoms detected. Do not delay emergency hospital evaluation.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href="tel:108"
                className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold flex items-center gap-1.5 shadow-sm transition"
              >
                <PhoneCall className="w-3.5 h-3.5" />
                Call 108 Ambulance
              </a>
              <a
                href="tel:112"
                className="px-3 py-1.5 rounded-lg bg-rose-700 hover:bg-rose-600 text-white text-xs font-bold flex items-center gap-1.5 shadow-sm transition"
              >
                <PhoneCall className="w-3.5 h-3.5" />
                Call 112 Emergency
              </a>
              <Link
                href="/patient/consultation"
                className="px-3 py-1.5 rounded-lg bg-white text-rose-900 hover:bg-rose-100 text-xs font-bold flex items-center gap-1.5 transition"
              >
                <Stethoscope className="w-3.5 h-3.5" />
                Book Urgent Doctor Consult
              </Link>
            </div>
          </div>
        )}

        {/* Narrative / Doctor Answer */}
        {message.answer && (
          <div
            className={`text-sm text-slate-200 leading-relaxed mb-3 rounded-xl p-3.5 shadow-sm border ${
              isClarificationMsg
                ? 'bg-amber-500/10 border-amber-500/30'
                : 'bg-slate-900/60 border-slate-800/80'
            }`}
          >
            <InlineText text={message.answer} />
          </div>
        )}

        {/* Structured Sections */}
        {hasSections && (
          <div className="space-y-3">
            {message.sections.map((section, si) => {
              const isAlert = section.icon === 'alert';
              return (
                <div
                  key={si}
                  className={`rounded-xl p-3.5 ${
                    isAlert
                      ? 'bg-rose-500/8 border border-rose-500/20'
                      : 'bg-slate-900/80 border border-slate-800'
                  }`}
                >
                  <div className="flex items-center gap-2 mb-2">
                    <SectionIcon
                      type={section.icon}
                      className={`w-3.5 h-3.5 shrink-0 ${
                        isAlert ? 'text-rose-400' : 'text-blue-400'
                      }`}
                    />
                    <span
                      className={`text-xs font-semibold ${
                        isAlert ? 'text-rose-300' : 'text-slate-200'
                      }`}
                    >
                      {section.heading}
                    </span>
                  </div>
                  {section.subtext && (
                    <p className="text-[11px] text-slate-400 mb-2 italic">{section.subtext}</p>
                  )}
                  <ul className="space-y-1.5">
                    {section.items.map((item, ii) => (
                      <li key={ii} className="flex items-start gap-2 text-xs text-slate-300 leading-relaxed">
                        <span
                          className={`mt-1.5 w-1.5 h-1.5 rounded-full shrink-0 ${
                            isAlert ? 'bg-rose-400' : 'bg-blue-500'
                          }`}
                        />
                        <InlineText text={item} />
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        )}

        {/* Fallback plain text */}
        {!hasSections && !message.sections && message.text && message.text !== message.answer && (
          <p className="text-sm text-slate-300 leading-relaxed whitespace-pre-wrap">
            {message.text}
          </p>
        )}

        {/* Reliable source passages (MedlinePlus, U.S. National Library of Medicine) */}
        {message.sources && message.sources.length > 0 && (
          <div className="mt-3.5 pt-3 border-t border-slate-800/80 space-y-2.5">
            <p className="text-xs text-slate-400">From MedlinePlus, U.S. National Library of Medicine</p>
            {message.sources.map((src) => (
              <div key={src.url} className="text-sm text-slate-300 leading-relaxed">
                <a
                  href={src.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-agent-id="chat.link.source"
                  data-agent-action="open-source"
                  data-agent-risk="read"
                  data-agent-label={`Open MedlinePlus page: ${src.title}`}
                  className="font-semibold text-blue-300 hover:text-blue-200 underline underline-offset-4"
                >
                  {src.title}
                </a>
                <p className="mt-1 text-slate-300">{src.excerpt}</p>
              </div>
            ))}
          </div>
        )}

        {/* Suggested Interactive Follow-up Questions / Clarification Quick-Reply Chips */}
        {((message.followUps && message.followUps.length > 0) || isClarificationMsg) && (
          <div className="mt-3.5 pt-3 border-t border-slate-800/80">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-400 mb-2">
              {isClarificationMsg ? (
                <HelpCircle className="w-3.5 h-3.5 text-amber-400" />
              ) : (
                <Sparkles className="w-3.5 h-3.5 text-amber-400" />
              )}
              <span>
                {isClarificationMsg ? 'Tap to Clarify Symptoms:' : 'Suggested Follow-up Questions:'}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(message.followUps?.length > 0
                ? message.followUps
                : ['Symptoms started today', 'I have a fever too', 'Pain is severe or worsening']
              ).map((q, qi) => (
                <button
                  key={qi}
                  type="button"
                  onClick={() => onSelectPrompt && onSelectPrompt(q)}
                  data-agent-id="chat.chip.followup"
                  data-agent-entity-id={`followup-${qi}`}
                  data-agent-action="select-followup"
                  data-agent-risk="write"
                  data-agent-label={`Follow-up prompt ${qi + 1}`}
                  className={`text-left px-2.5 py-1.5 rounded-lg border text-xs transition group flex items-center gap-1.5 ${
                    isClarificationMsg
                      ? 'bg-amber-500/10 hover:bg-amber-500/20 border-amber-500/30 text-amber-200 hover:text-white'
                      : 'bg-slate-900/90 hover:bg-slate-800 border-slate-800 hover:border-blue-500/40 text-blue-300 hover:text-white'
                  }`}
                >
                  <span>{q}</span>
                  <ArrowRight className="w-3 h-3 text-slate-500 group-hover:text-blue-400 group-hover:translate-x-0.5 transition shrink-0" />
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Disclaimer */}
        {message.disclaimer && (
          <div className="mt-3 flex items-start gap-2 p-2.5 rounded-lg bg-amber-500/8 border border-amber-500/15">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
            <p className="text-[11px] text-amber-200/80 leading-relaxed">{message.disclaimer}</p>
          </div>
        )}

        <div className="mt-2 text-[10px] text-slate-500 font-mono">{message.timestamp}</div>
      </div>
    </div>
  );
}

/* ─── User message bubble ─── */
function UserMessage({ message }) {
  return (
    <div className="flex items-start gap-3 justify-end animate-slideInRight">
      <div className="max-w-[75%]">
        <div className="bg-blue-600 text-white rounded-2xl rounded-tr-sm px-4 py-3 text-sm leading-relaxed shadow-sm shadow-blue-600/20">
          {message.text}
        </div>
        <div className="mt-1 text-[10px] text-slate-500 font-mono text-right">
          {message.timestamp}
          {message.pincode && <span className="ml-1.5 text-slate-600">· {message.pincode}</span>}
        </div>
      </div>
      <div className="w-8 h-8 rounded-xl bg-slate-800 border border-slate-700 flex items-center justify-center shrink-0 mt-0.5">
        <User className="w-4 h-4 text-slate-300" />
      </div>
    </div>
  );
}

/* ─── Animated typing indicator ─── */
function TypingIndicator() {
  return (
    <div className="flex items-start gap-3 animate-slideIn">
      <div className="w-8 h-8 rounded-xl bg-blue-600/20 border border-blue-500/25 flex items-center justify-center shrink-0">
        <Bot className="w-4 h-4 text-blue-400" />
      </div>
      <div className="bg-slate-900 border border-slate-800 rounded-2xl rounded-tl-sm px-4 py-3 flex items-center gap-1.5">
        <span className="w-2 h-2 rounded-full bg-slate-500 animate-bounce" style={{ animationDelay: '0ms' }} />
        <span className="w-2 h-2 rounded-full bg-slate-500 animate-bounce" style={{ animationDelay: '150ms' }} />
        <span className="w-2 h-2 rounded-full bg-slate-500 animate-bounce" style={{ animationDelay: '300ms' }} />
        <span className="ml-1.5 text-xs text-slate-400">Analyzing query...</span>
      </div>
    </div>
  );
}

/* ─── Main Page ─── */
export default function MultilingualChatPage() {
  const { registerTool } = useCopilot();
  const { authFetch } = useAuth() || {};
  const [messages, setMessages] = useState([
    {
      id: 'm-init',
      sender: 'assistant',
      answer: 'Hello! I\'m your Multilingual Medical AI Assistant. Ask health questions in English, Romanized Hindi (Hinglish), or Romanized Kannada (Kanglish) and I\'ll provide personalized clinical guidance.',
      conditionTitle: 'Clinical Triage & Assessment',
      sections: null,
      followUps: [
        'stomach ache during menstruation any remedies?',
        'stomach ache due to migraines',
        'Mujhe 3 din se tez bukhar aur sar dard ho raha hai'
      ],
      disclaimer: null,
      detectedLang: null,
      detectedCondition: null,
      // Set in the browser after mount; rendering it on the server gave a different time format.
      timestamp: '',
    },
  ]);

  const [inputMessage, setInputMessage] = useState('');
  const [pincode, setPincode] = useState('');

  useEffect(() => {
    const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    setMessages((prev) => prev.map((m, i) => (i === 0 && !m.timestamp ? { ...m, timestamp: time } : m)));
  }, []);
  const [loading, setLoading] = useState(false);
  const [surgeAlert, setSurgeAlert] = useState(null);
  const [isEmergencyActive, setIsEmergencyActive] = useState(false);
  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);
  const sessionIdRef = useRef(null);

  if (!sessionIdRef.current) {
    if (typeof window !== 'undefined') {
      const stored = window.sessionStorage.getItem('telehealth_chat_session_id');
      if (stored) {
        sessionIdRef.current = stored;
      } else {
        const created = `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
        window.sessionStorage.setItem('telehealth_chat_session_id', created);
        sessionIdRef.current = created;
      }
    } else {
      sessionIdRef.current = `sess-${Date.now().toString(36)}`;
    }
  }

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, loading]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const saved = window.sessionStorage.getItem('telehealth_emergency_active') === '1';
      if (saved) setIsEmergencyActive(true);
    } catch {}
  }, []);

  useEffect(() => {
    const hasEmergencyMsg = messages.some((m) => Boolean(m.isEmergency));
    if (hasEmergencyMsg) {
      setIsEmergencyActive(true);
      if (typeof window !== 'undefined') {
        try {
          window.sessionStorage.setItem('telehealth_emergency_active', '1');
          window.dispatchEvent(new CustomEvent('telehealth:emergency-changed', { detail: { isEmergency: true } }));
        } catch {}
      }
    }
  }, [messages]);

  useVacpEntity({
    id: 'chat.portal',
    kind: 'portal',
    title: 'Vernacular Clinical AI Triage Chat',
    description: 'Multilingual symptom triage supporting English, Hinglish, and Kanglish with emergency intercept.',
    edges: [
      { to: 'chat.input.composer', relation: 'contains' },
      { to: 'chat.panel.messages', relation: 'contains' },
    ],
  });

  useVacpEntity({
    id: 'chat.input.composer',
    kind: 'form',
    title: 'Symptom Message Composer',
    description: 'Symptom text and regional pincode input.',
    domAgentId: 'chat.input.message',
    edges: [{ to: 'chat.panel.messages', relation: 'triggers' }],
  });

  useVacpEntity({
    id: 'chat.panel.messages',
    kind: 'view',
    title: 'Clinical Triage Conversation Stream',
    description: 'Structured clinical responses, follow-ups, and emergency 108/112 banners.',
  });

  useVacpState('chatPincode', pincode, {
    bucket: 'params',
    onRollback: (prevPin) => setPincode(String(prevPin || '')),
  });
  useVacpState('isEmergency', isEmergencyActive, { bucket: 'summaryMetrics' });
  useVacpState('chatMessageCount', messages.length, { bucket: 'summaryMetrics' });

  useVacpAction({
    id: 'chat.prefill_symptom',
    targetRef: 'chat.input.composer',
    title: 'Prefill Symptom Query',
    description: 'Prefill the symptom composer and optional regional pincode.',
    risk: 'read',
    domAgentId: 'chat.input.message',
    parametersSchema: {
      type: 'object',
      properties: {
        symptomText: { type: 'string' },
        pincode: { type: 'string' },
      },
      required: ['symptomText'],
    },
    handler: async ({ symptomText, pincode: nextPin } = {}) => {
      if (typeof symptomText === 'string') setInputMessage(symptomText);
      if (nextPin && ['560001', '560038', '560034', '560085'].includes(String(nextPin))) {
        setPincode(String(nextPin));
      }
      setTimeout(() => inputRef.current?.focus(), 60);
      return { prefilled: true, pincode: nextPin || pincode };
    },
  });

  useVacpAction({
    id: 'chat.submit_triage',
    targetRef: 'chat.input.composer',
    title: 'Submit Clinical Triage Query',
    description: 'Submit a symptom message to the Vernacular Clinical AI triage engine.',
    risk: 'write',
    domAgentId: 'chat.btn.send',
    enabled: !loading,
    disabledReason: loading ? 'Awaiting current triage response' : null,
    parametersSchema: {
      type: 'object',
      properties: {
        message: { type: 'string' },
        pincode: { type: 'string' },
      },
      required: ['message'],
    },
    handler: async ({ message, pincode: nextPin } = {}) => {
      if (nextPin && ['560001', '560038', '560034', '560085'].includes(String(nextPin))) {
        setPincode(String(nextPin));
      }
      await handleSend(message);
      return { submitted: true, pincode: nextPin || pincode };
    },
  });

  useEffect(() => {
    return registerTool({
      name: 'ui_prefill_chat_symptom',
      description: 'Prefill symptom text and optional regional pincode in the Vernacular AI Chat input.',
      risk: 'read',
      targetAgentId: 'chat.input.message',
      parametersSchema: {
        type: 'object',
        properties: {
          symptomText: { type: 'string' },
          pincode: { type: 'string' },
        },
        required: ['symptomText'],
      },
      handler: async ({ symptomText, pincode: nextPin } = {}) => {
        if (typeof symptomText === 'string') {
          setInputMessage(symptomText);
        }
        if (nextPin && ['560001', '560038', '560034', '560085'].includes(String(nextPin))) {
          setPincode(String(nextPin));
        }
        setTimeout(() => inputRef.current?.focus(), 60);
        return { prefilled: true, pincode: nextPin || pincode };
      },
    });
  }, [registerTool, pincode]);

  const samplePrompts = [
    { label: 'Fall Trauma', text: 'my stomach is paining due to a fall' },
    { label: 'Period Pain', text: 'stomach ache during menstruation any remedies?' },
    { label: 'Hinglish', text: 'Mujhe 3 din se tez bukhar aur sar dard ho raha hai' },
    { label: 'Chest Triage', text: 'Left side chest tightness and shortness of breath' },
  ];

  const handleSend = async (textToSend) => {
    const query = textToSend || inputMessage;
    if (!query.trim() || loading) return;

    const userMsg = {
      id: `usr-${Date.now()}`,
      sender: 'user',
      role: 'user',
      text: query,
      content: query,
      pincode,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    const historyPayload = messages
      .slice(-6)
      .map((m) => ({
        role: m.role || (m.sender === 'user' ? 'user' : 'assistant'),
        content: m.content || m.text || m.answer || '',
      }))
      .filter((m) => m.content);

    setMessages((prev) => [...prev, userMsg]);
    setInputMessage('');
    setLoading(true);

    try {
      // Signed-in patients send their token so their report counts toward outbreak surveillance.
      // Anonymous visitors still get answers; the server does not count them.
      const requestInit = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: query,
          pincode,
          sessionId: sessionIdRef.current,
          history: historyPayload,
        }),
      };
      let res = authFetch
        ? await authFetch('/api/chat/message', requestInit)
        : await fetch(`${BACKEND_BASE_URL}/api/chat/message`, requestInit);
      if (res.status === 401) {
        // Stale or expired token: retry anonymously so the user still gets an answer.
        res = await fetch(`${BACKEND_BASE_URL}/api/chat/message`, requestInit);
      }

      if (!res.ok) {
        throw new Error(`Server returned HTTP ${res.status}`);
      }

      const data = await res.json();
      const condSlug = data.detected_condition || data.condition || 'general';
      const isEmergency = Boolean(
        data.isEmergency ||
        data.redFlagsPresent ||
        data.rag_telemetry?.clinicalExtraction?.red_flags_present ||
        EMERGENCY_CONDITIONS.has(condSlug)
      );

      const botMsg = {
        id: `bot-${Date.now()}`,
        sender: 'assistant',
        role: 'assistant',
        answer: data.answer,
        content: data.answer,
        conditionTitle: data.condition_title || data.condition,
        sections: data.sections || null,
        followUps: data.followUps || [],
        sources: Array.isArray(data.sources) ? data.sources : [],
        ragTelemetry: data.rag_telemetry || null,
        disclaimer: data.disclaimer || null,
        detectedLang: data.detected_language,
        detectedCondition: condSlug,
        intent: data.intent || (condSlug === 'clarification_needed' ? 'clarification_needed' : 'clinical_triage'),
        isEmergency,
        isCrisis: Boolean(data.isCrisis),
        isUrgent: Boolean(data.isUrgent),
        helplines: Array.isArray(data.helplines) ? data.helplines : null,
        redFlagsPresent: Boolean(data.redFlagsPresent || data.rag_telemetry?.clinicalExtraction?.red_flags_present),
        isVernacular: data.isVernacular,
        isOffline: false,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      };

      setMessages((prev) => [...prev, botMsg]);

      if (data.surgeAlertCreated) {
        setSurgeAlert({
          condition: data.detected_condition,
          pincode: data.pincode,
          count: data.alertDetails?.queryCount || 5,
        });
      }
    } catch (_err) {
      // Resilient local clinical synthesizer: provides tailored guidance even if backend is offline
      const fallback = getResilientLocalAdvice(query);

      setMessages((prev) => [
        ...prev,
        {
          id: `bot-fallback-${Date.now()}`,
          sender: 'assistant',
          role: 'assistant',
          answer: fallback.answer,
          content: fallback.answer,
          conditionTitle: fallback.conditionTitle,
          sections: fallback.sections,
          followUps: fallback.followUps || [],
          disclaimer: '⚠️ MANDATORY DISCLAIMER: AI clinical support guidance in resilient offline mode. Please consult a licensed physician or call 108 / 112 if severe symptoms develop.',
          detectedLang: fallback.detectedLang,
          detectedCondition: fallback.conditionSlug,
          intent: fallback.intent,
          isEmergency: Boolean(fallback.isEmergency),
          redFlagsPresent: Boolean(fallback.redFlagsPresent),
          isVernacular: fallback.isVernacular,
          isOffline: true,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        },
      ]);
    } finally {
      setLoading(false);
      setTimeout(() => inputRef.current?.focus(), 100);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <style>{`
        @keyframes slideIn {
          from { opacity: 0; transform: translateY(10px); }
          to   { opacity: 1; transform: translateY(0); }
        }
        @keyframes slideInRight {
          from { opacity: 0; transform: translateX(12px); }
          to   { opacity: 1; transform: translateX(0); }
        }
        .animate-slideIn      { animation: slideIn 0.28s cubic-bezier(0.22,1,0.36,1) both; }
        .animate-slideInRight { animation: slideInRight 0.24s cubic-bezier(0.22,1,0.36,1) both; }
      `}</style>

      <Header />

      <main className="flex-1 max-w-3xl w-full mx-auto px-4 sm:px-6 py-8 flex flex-col">
        {/* Page Header */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between pb-5 border-b border-slate-800 gap-4 mb-6">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <div className="w-8 h-8 rounded-xl bg-blue-600/15 border border-blue-500/25 flex items-center justify-center">
                <MessageCircle className="w-4 h-4 text-blue-400" />
              </div>
              <h1 className="text-lg font-bold tracking-tight text-white">
                Vernacular Clinical AI
              </h1>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              Qwen3.8-27B (AMD TokenLab) · Vector RAG · Hinglish & Kanglish
            </p>
          </div>

          <div className="flex items-center gap-2 bg-slate-900 border border-slate-800 px-3 py-1.5 rounded-xl text-xs">
            <MapPin className="w-3.5 h-3.5 text-rose-400 shrink-0" />
            <label htmlFor="chat-pincode" className="text-slate-400">Your pincode</label>
            <input
              id="chat-pincode"
              type="text"
              inputMode="numeric"
              maxLength={6}
              value={pincode}
              onChange={(e) => setPincode(e.target.value.replace(/[^0-9]/g, ''))}
              placeholder="optional"
              data-agent-id="chat.select.pincode"
              data-agent-action="select-pincode"
              data-agent-risk="read"
              data-agent-label="Your Pincode"
              className="w-20 bg-transparent text-white font-mono text-xs placeholder:text-slate-500 focus:outline-none"
            />
          </div>
        </div>

        {/* Surge Alert Banner */}
        {surgeAlert && (
          <div className="mb-5 p-3.5 rounded-xl bg-amber-500/8 border border-amber-500/20 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 animate-slideIn">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <p className="text-xs font-semibold text-amber-200">
                  Regional Outbreak Alert — Pincode {surgeAlert.pincode}
                </p>
                <p className="text-xs text-amber-300/70 mt-0.5">
                  {surgeAlert.count} queries for <strong className="capitalize">{surgeAlert.condition}</strong> in 24h. Pharmacies notified via STOMP.
                </p>
              </div>
            </div>
            <Link
              href="/pharmacy/alerts"
              className="shrink-0 px-3 py-1.5 rounded-lg bg-amber-500 text-slate-950 font-semibold text-xs flex items-center gap-1.5 hover:bg-amber-400 transition"
            >
              <Building2 className="w-3 h-3" />
              Pharmacy Dashboard
              <ArrowRight className="w-3 h-3" />
            </Link>
          </div>
        )}

        {/* Chat Window */}
        <div className="flex-1 flex flex-col bg-slate-900/50 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
          {/* Messages */}
          <div className="flex-1 overflow-y-auto p-5 space-y-5 min-h-[460px] max-h-[560px] scroll-smooth">
            {messages.map((m, idx) => {
              const isUser = m.sender === 'user';
              const isLatest = idx === messages.length - 1;
              if (isUser) return <UserMessage key={m.id} message={m} />;
              return (
                <AssistantMessage
                  key={m.id}
                  message={m}
                  isLatest={isLatest}
                  onSelectPrompt={(promptText) => handleSend(promptText)}
                />
              );
            })}

            {loading && <TypingIndicator />}

            <div ref={messagesEndRef} />
          </div>

          {/* Quick Prompts (shown only on initial screen to avoid clutter) */}
          {messages.length <= 1 && (
            <div className="px-4 py-2.5 border-t border-slate-800/60 bg-slate-950/50">
              <div className="flex flex-wrap gap-1.5">
                {samplePrompts.map((p, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => handleSend(p.text)}
                    disabled={loading}
                    data-agent-id="chat.chip.sample"
                    data-agent-entity-id={`sample-${i}`}
                    data-agent-action="select-sample-prompt"
                    data-agent-risk="write"
                    data-agent-label={p.label}
                    className="px-2.5 py-1 rounded-lg bg-slate-900/90 hover:bg-slate-800 border border-slate-800 text-xs text-slate-300 hover:text-white transition flex items-center gap-1.5"
                  >
                    <span className="text-[10px] text-blue-400 font-semibold">{p.label}</span>
                    <span className="truncate max-w-[220px]">{p.text}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Input Bar */}
          <div className="p-3 border-t border-slate-800 bg-slate-950/80">
            <form
              onSubmit={(e) => { e.preventDefault(); handleSend(); }}
              className="flex items-center gap-2"
            >
              <input
                ref={inputRef}
                type="text"
                value={inputMessage}
                onChange={(e) => setInputMessage(e.target.value)}
                data-agent-id="chat.input.message"
                data-agent-action="input-symptom"
                data-agent-risk="read"
                data-agent-label="Symptom Message Input"
                placeholder="Describe symptoms in Hindi, Kannada or English…"
                className="flex-1 bg-slate-900 border border-slate-800 rounded-xl px-4 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500/60 transition"
              />
              <button
                type="submit"
                disabled={loading || !inputMessage.trim()}
                data-agent-id="chat.btn.send"
                data-agent-action="send-message"
                data-agent-risk="write"
                data-agent-label="Send Symptom Message"
                className="p-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white transition flex items-center justify-center shrink-0 shadow-sm shadow-blue-600/30"
              >
                {loading
                  ? <RefreshCw className="w-4 h-4 animate-spin" />
                  : <Send className="w-4 h-4" />
                }
              </button>
            </form>
          </div>
        </div>
      </main>
    </div>
  );
}
