'use client';

import React, { useState, useRef, useEffect } from 'react';
import Header from '../../../components/Header';
import {
  Send,
  Sparkles,
  MapPin,
  Globe,
  AlertTriangle,
  Building2,
  ArrowRight,
  Home,
  Pill,
  ShieldAlert,
  Bot,
  User,
  Zap,
  MessageCircle,
  RefreshCw,
  CheckCircle2,
  Activity
} from 'lucide-react';
import Link from 'next/link';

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

/* ─── Resilient Client-Side Clinical Fallback Synthesizer ─── */
function getResilientLocalAdvice(query) {
  const text = String(query || '').toLowerCase().trim();

  // 0. Conversational Greeting / Non-Clinical Check
  const greetingWords = ['hello', 'hi', 'hey', 'namaste', 'namaskara', 'greetings', 'good morning', 'good afternoon', 'good evening', 'who are you', 'what can you do', 'how are you', 'thank you', 'thanks'];
  const hasGreeting = greetingWords.some((g) => text === g || text.startsWith(g + ' ') || text.endsWith(' ' + g));
  const hasSymptoms = ['pain', 'dard', 'novu', 'nusatet', 'fever', 'bukhar', 'jwara', 'cough', 'kemmu', 'vomit', 'stomach', 'head', 'tali', 'thale', 'chhati', 'chest', 'bleed'].some((w) => text.includes(w));
  if (hasGreeting && !hasSymptoms) {
    return {
      conditionTitle: 'Clinical AI Assistant',
      conditionSlug: 'greeting',
      detectedLang: 'English',
      isVernacular: false,
      answer: 'Hello! I am your Clinical Medical AI Assistant. How can I help you today? Please describe your symptoms or any health questions you have.',
      sections: null,
      followUps: [
        'I have a headache and eye strain',
        'Mujhe bukhar aur sar dard hai',
        'Stomach ache and acid reflux',
        'Nang tali nusatet',
      ],
    };
  }

  const isNegatedFall = /\b(not|didn't|did not|never|no)\s+(fall|fell|falling|injury|trauma|hit|accident|slip)\b/i.test(text);

  // 1. Blunt Abdominal Trauma / Fall Injury
  if (
    !isNegatedFall &&
    (text.includes('fall') || text.includes('fell') || text.includes('accident') || text.includes('injury') || text.includes('hit') || text.includes('chot') || text.includes('slip') || text.includes('trip')) &&
    (text.includes('stomach') || text.includes('pet') || text.includes('abdomen') || text.includes('belly') || text.includes('hotte'))
  ) {
    return {
      conditionTitle: 'Blunt Abdominal Trauma & Fall-Induced Internal Injury Assessment',
      conditionSlug: 'trauma_abdominal',
      detectedLang: 'English',
      isVernacular: false,
      answer: 'Experiencing stomach or abdominal pain following a physical fall is a serious sign of potential blunt abdominal trauma. Even in the absence of surface cuts or visible bruising, blunt impact forces can cause abdominal wall contusion, hematoma, or internal organ injury to the spleen or liver. This requires immediate clinical trauma evaluation rather than digestive home care.',
      sections: [
        {
          heading: 'Care Guidance & Home Remedies',
          icon: 'home',
          items: [
            'Rest in a comfortable lying position with knees slightly bent to reduce abdominal wall tension.',
            'Apply a towel-wrapped cold ice pack to painful surface areas for 15 minutes to limit contusion swelling.',
            'DO NOT ingest heavy meals, milk, or large volumes of water until evaluated by a trauma physician (in case urgent ultrasound or imaging is required).',
            'Avoid pressing, massaging, or palpating the painful abdomen deeply.'
          ]
        },
        {
          heading: 'Recommended Over-The-Counter Options',
          icon: 'pill',
          items: [
            'STRICTLY CONTRAINDICATED: Do NOT take Aspirin, Ibuprofen, Diclofenac, or NSAIDs — they inhibit clotting and heighten the risk of severe internal bleeding after trauma.',
            'Paracetamol 650mg may only be taken if specifically approved by a trauma doctor.',
            'Do NOT take digestive antacids, laxatives, or anti-spasmodic drugs for trauma pain.'
          ]
        },
        {
          heading: 'Red Flag Warning Signs',
          icon: 'alert',
          subtext: 'Seek immediate emergency hospital care (Call 108 / 112) if you observe:',
          items: [
            'Signs of hypovolemic shock: sudden dizziness, cold clammy skin, rapid weak pulse, or fainting.',
            'Rigid, tense, "board-like" abdominal wall or severe rebound tenderness.',
            'Visible bruising around the navel (Cullen\'s sign) or on the flanks (Grey Turner\'s sign).',
            'Vomiting blood, blood in urine, or black tarry stools.'
          ]
        }
      ],
      followUps: [
        'When is stomach pain after a fall considered a medical emergency?',
        'Why are painkillers like Ibuprofen strictly forbidden after an injury or fall?',
        'What tests do doctors perform to check for internal bleeding after a fall?'
      ]
    };
  }

  // 1b. Cephalea & Tension / Migraine Headache (Isolated)
  if (
    (text.includes('head') || text.includes('sar') || text.includes('tale') || text.includes('tali') || text.includes('thale') || text.includes('migraine')) &&
    (text.includes('pain') || text.includes('dard') || text.includes('novu') || text.includes('nusatet') || text.includes('panin') || text.includes('ache') || text.includes('headache') || text.includes('migraine'))
  ) {
    const isKanglish = text.includes('tali') || text.includes('thale') || text.includes('tale') || text.includes('nusatet');
    const isHinglish = text.includes('sar') || text.includes('dard');
    return {
      conditionTitle: 'Cephalea & Tension / Migraine Headache Management',
      conditionSlug: 'headache',
      detectedLang: isKanglish ? 'Romanized Kannada (Kanglish)' : isHinglish ? 'Romanized Hindi (Hinglish)' : 'English',
      isVernacular: isKanglish || isHinglish,
      answer: isKanglish
        ? 'Tale novu (headache) samanyavagi tanava, screen noduvudu athava dehydration-ninda aguttade. Shanta kotadiyalli aaram madi, neeru kudiyiri.'
        : isHinglish
        ? 'Sar dard hona aksar thakan, tanav ya paani ki kami ki wajah se hota hai. Shaant kamre mein aaram karna aur paani peena asardaar hota hai.'
        : 'Experiencing head pain or a tension headache is commonly triggered by scalp/neck muscular contraction, prolonged screen exposure, dehydration, or stress. Resting in a quiet, low-light environment and rehydrating provide prompt relief.',
      sections: [
        {
          heading: 'Care Guidance & Home Remedies',
          icon: 'home',
          items: [
            'Retreat to a cool, dimly lit, silent room away from bright screens and noisy stimuli.',
            'Hydration: Drink 500ml of cool water or electrolyte fluid immediately.',
            'Apply an ice pack wrapped in a clean towel across your forehead or temples for 15-minute intervals.',
            'Gently massage your neck and shoulder muscles to release cervical tension.'
          ]
        },
        {
          heading: 'Recommended Over-The-Counter Options',
          icon: 'pill',
          items: [
            'Paracetamol 650mg or Ibuprofen 400mg taken with a full glass of water.',
            'A small cup of warm tea or black coffee (caffeine provides mild cranial vasoconstriction).',
            'Herbal balms containing menthol applied to temples for sensory cooling.'
          ]
        },
        {
          heading: 'Red Flag Warning Signs',
          icon: 'alert',
          subtext: 'Seek immediate emergency clinical care if you notice:',
          items: [
            'Sudden explosive "thunderclap" headache reaching maximum intensity within seconds.',
            'Headache with stiff neck, high fever, mental confusion, or altered speech.',
            'Focal neurological deficits: unilateral weakness, vision loss, or facial numbness.'
          ]
        }
      ],
      followUps: [
        'What is the difference between a tension headache and a migraine?',
        'Does drinking water cure dehydration headaches?',
        'When should I see a doctor for recurring headaches?'
      ]
    };
  }

  // 2. Compound: Migraine + Stomach / Nausea
  if (
    (text.includes('migraine') || text.includes('headache') || text.includes('sar dard') || text.includes('tale novu')) &&
    (text.includes('stomach') || text.includes('pet') || text.includes('hotte') || text.includes('nausea') || text.includes('vomit') || text.includes('ulti'))
  ) {
    return {
      conditionTitle: 'Migraine with Gastric Stasis & Abdominal Discomfort',
      conditionSlug: 'migraine_gastric',
      detectedLang: 'English',
      isVernacular: false,
      answer: 'Experiencing stomach pain, nausea, and cramping alongside a migraine is medically recognized as migraine-associated gastric stasis (or abdominal migraine). Neurochemical surges (notably serotonin and dopamine) stimulate the vagus nerve and slow stomach motility, causing nausea and delayed digestion alongside head pain.',
      sections: [
        {
          heading: 'Care Guidance & Home Remedies',
          icon: 'home',
          items: [
            'Rest in a completely dark, silent room away from screens, loud audio, and harsh food odors.',
            'Apply an ice pack to your temples or neck while placing a lukewarm compress on your upper abdomen.',
            'Sip cold ginger tea, electrolyte water, or peppermint water in small spoonfuls rather than gulping.',
            'Avoid heavy, greasy, spicy, or acidic meals until acute nausea and gastric cramping settle down.'
          ]
        },
        {
          heading: 'Recommended Over-The-Counter Options',
          icon: 'pill',
          items: [
            'Paracetamol 650mg is gentler on an irritated stomach than NSAIDs (take with a light cracker).',
            'Domperidone 10mg or Ondansetron 4mg (if prescribed by a doctor) taken before analgesics aids absorption.',
            'Antacid gel (Magaldrate + Simethicone) soothes burning epigastric distress.',
            'CAUTION: Avoid taking high-dose Ibuprofen or Aspirin on an empty or severely upset stomach.'
          ]
        },
        {
          heading: 'Red Flag Warning Signs',
          icon: 'alert',
          subtext: 'Seek immediate emergency care if you notice:',
          items: [
            'Sudden explosive "thunderclap" headache reaching peak intensity in seconds.',
            'Persistent projectile vomiting making it impossible to retain fluids for >12 hours.',
            'Stiff neck accompanied by high fever or confusion.',
            'Visual disturbances, slurred speech, or weakness on one side of the body.'
          ]
        }
      ],
      followUps: [
        'Can dehydration trigger both migraine and stomach ache?',
        'Which medicine works fastest for nausea with headache?',
        'Should I try to eat anything or fast until it passes?',
        'When does a migraine require emergency ER care?'
      ]
    };
  }

  // 2. Menstruation / Dysmenorrhea
  if (
    text.includes('menstruat') || text.includes('period') || text.includes('periods') || text.includes('masik') ||
    text.includes('dysmenorrhea') || (text.includes('cramp') && (text.includes('pelvic') || text.includes('uterus') || text.includes('lower belly') || text.includes('time of month')))
  ) {
    return {
      conditionTitle: 'Primary Dysmenorrhea (Menstrual Cramps & Pelvic Pain)',
      conditionSlug: 'menstruation',
      detectedLang: 'English',
      isVernacular: false,
      answer: 'Menstrual stomach pain and pelvic cramping are triggered by uterine prostaglandins that stimulate smooth-muscle contractions to shed the lining. These contractions temporarily constrict local blood vessels, radiating discomfort into your lower abdomen, pelvis, lower back, and thighs.',
      sections: [
        {
          heading: 'Care Guidance & Home Remedies',
          icon: 'home',
          items: [
            'Apply continuous heat (heating pad or hot water bottle at ~40°C) to your lower abdomen for 20 minutes (clinically proven as effective as mild analgesics).',
            'Gentle pelvic yoga: child\'s pose, reclining butterfly, and cat-cow stretches release pelvic floor muscle tension.',
            'Stay thoroughly hydrated with warm chamomile tea or warm water — dehydration amplifies uterine spasms.',
            'Avoid excess caffeine, salty snacks, and carbonated beverages which exacerbate pelvic bloating.'
          ]
        },
        {
          heading: 'Recommended Over-The-Counter Options',
          icon: 'pill',
          items: [
            'Ibuprofen 400mg taken with food every 6 to 8 hours (NSAIDs directly suppress prostaglandin production).',
            'Buscopan (Hyoscine butylbromide 10mg) relieves spasmodic smooth-muscle abdominal cramps.',
            'Mefenamic Acid 500mg TDS for up to 3 days if prescribed for severe dysmenorrhea.',
            'Paracetamol 650mg is a gentle alternative if you experience gastric sensitivity to NSAIDs.'
          ]
        },
        {
          heading: 'Red Flag Warning Signs',
          icon: 'alert',
          subtext: 'Seek immediate clinical care if you notice:',
          items: [
            'Severe pelvic pain unresponsive to NSAIDs lasting more than 72 hours (requires endometriosis/fibroid workup).',
            'Heavy menstrual bleeding soaking through one or more pads/tampons every hour for 2+ consecutive hours.',
            'Fever above 101°F with foul-smelling vaginal discharge or severe pelvic tenderness.',
            'Severe sudden dizziness, extreme pallor, or fainting spells.'
          ]
        }
      ],
      followUps: [
        'Is Ibuprofen or Paracetamol better for menstrual cramps?',
        'Does heat therapy really work as well as medicine?',
        'Why does caffeine make period pain worse?',
        'How can I tell the difference between normal cramps and endometriosis?'
      ]
    };
  }

  // 3. Body Pain / Muscle Soreness (DOMS)
  if (
    text.includes('workout') || text.includes('gym') || text.includes('exercise') || text.includes('muscle pain') ||
    text.includes('badan dard') || text.includes('mai novu') || text.includes('soreness') || text.includes('lifting')
  ) {
    return {
      conditionTitle: 'Delayed Onset Muscle Soreness (DOMS) & Myalgia',
      conditionSlug: 'muscle_pain',
      detectedLang: 'English',
      isVernacular: false,
      answer: 'Post-workout body soreness is typically Delayed Onset Muscle Soreness (DOMS), caused by micro-tears in muscle fibers and subsequent localized inflammatory repair. It usually peaks 24 to 48 hours after strenuous physical exertion and is a normal physiological adaptation.',
      sections: [
        {
          heading: 'Care Guidance & Home Remedies',
          icon: 'home',
          items: [
            'Active recovery: light 15-minute walking, easy cycling, or gentle dynamic mobility movements to flush out metabolic waste.',
            'Contrast water therapy: alternate warm shower (2 mins) and cool water (30 secs) to boost muscular circulation.',
            'Rehydrate aggressively with electrolytes (ORS, coconut water, sodium/potassium fluids).',
            'Prioritize 8+ hours of sleep and high-protein nutrition (eggs, lentils, paneer, tofu) to accelerate tissue repair.'
          ]
        },
        {
          heading: 'Recommended Over-The-Counter Options',
          icon: 'pill',
          items: [
            'Paracetamol 650mg after meals for systemic aches (preferred over heavy NSAIDs which can slow muscle protein synthesis).',
            'Topical pain-relief gel (Diclofenac or Methyl Salicylate) massaged gently over tight muscle groups.',
            'Magnesium glycinate supplement (200-300mg) at bedtime supports neuromuscular relaxation.'
          ]
        },
        {
          heading: 'Red Flag Warning Signs',
          icon: 'alert',
          subtext: 'Seek urgent medical attention if you observe:',
          items: [
            'Tea-colored or dark brownish urine (CRITICAL: signs of rhabdomyolysis — seek emergency care immediately).',
            'Severe localized swelling with tense, rock-hard firmness (compartment syndrome risk).',
            'Audible pop or acute tearing sensation with complete joint inability.'
          ]
        }
      ],
      followUps: [
        'Should I workout while I still have body soreness?',
        'Does stretching help sore muscles recover faster?',
        'What is rhabdomyolysis and how do I know if I have it?'
      ]
    };
  }

  // 4. Chest Pain / Cardiac Triage
  if (text.includes('chest') || text.includes('chhati') || text.includes('ede novu')) {
    return {
      conditionTitle: 'Chest Discomfort Cardiopulmonary Triage',
      conditionSlug: 'chest_pain',
      detectedLang: 'English',
      isVernacular: false,
      answer: 'Chest discomfort warrants prompt medical evaluation. While chest pain can stem from benign causes like musculoskeletal strain, GERD acid reflux, or panic attacks, cardiovascular etiologies must be excluded first.',
      sections: [
        {
          heading: 'Care Guidance & Home Remedies',
          icon: 'home',
          items: [
            'Cease all physical activity immediately; sit upright in a comfortable, supportive chair.',
            'Loosen tight neckwear and clothing around your chest and waist.',
            'Breathe slowly and rhythmically through your nose to relieve anxiety hyperventilation.'
          ]
        },
        {
          heading: 'Recommended Over-The-Counter Options',
          icon: 'pill',
          items: [
            'If you have a known history of acid reflux / GERD: take an antacid liquid (Gelusil / Digene).',
            'DO NOT take random analgesics if cardiovascular cause cannot be ruled out.'
          ]
        },
        {
          heading: 'Red Flag Warning Signs',
          icon: 'alert',
          subtext: 'CALL EMERGENCY SERVICES (108 / 112 / 911) IMMEDIATELY if you observe:',
          items: [
            'Crushing, heaviness, or tightening sensation across the chest.',
            'Pain radiating into the left arm, neck, jaw, back, or upper abdomen.',
            'Accompanied by cold sweating, severe breathlessness, lightheadedness, or nausea.'
          ]
        }
      ],
      followUps: [
        'How can I differentiate between acidity heartburn and a heart attack?',
        'What should I do while waiting for an emergency ambulance?'
      ]
    };
  }

  // 5. Fever / Febrile illness
  if (text.includes('fever') || text.includes('bukhar') || text.includes('jwara') || text.includes('chills')) {
    const isHinglish = text.includes('bukhar');
    const isKanglish = text.includes('jwara');
    return {
      conditionTitle: 'Acute Febrile Syndrome & Pyrexia Care',
      conditionSlug: 'fever',
      detectedLang: isHinglish ? 'Hinglish (Hindi)' : isKanglish ? 'Kanglish (Kannada)' : 'English',
      isVernacular: isHinglish || isKanglish,
      answer: isHinglish
        ? 'Bukhar sharir ki immune system ki ladayi hai jo sankramana ke khilaf hoti hai. Hydration banaye rakhna aur sahi samay par dawai lena zaroori hai.'
        : isKanglish
        ? 'Jwara shareerada rogani rodhaka shakthiya sanketavagide. Dharalavagi neeru kudiyiri mattu vishranti thegedukolli.'
        : 'Fever is an immune response signaling that your body is actively combating an infectious agent. Keeping well-hydrated and managing body temperature safely is the clinical priority.',
      sections: [
        {
          heading: 'Care Guidance & Home Remedies',
          icon: 'home',
          items: [
            'Maintain aggressive oral hydration with ORS, clean water, coconut water, and warm broths.',
            'Rest in a well-ventilated, comfortably temperate room; avoid heavy wool blankets.',
            'Tepid sponge bathing with lukewarm water if temperature exceeds 101°F.'
          ]
        },
        {
          heading: 'Recommended Over-The-Counter Options',
          icon: 'pill',
          items: [
            'Paracetamol 650mg every 6 to 8 hours with food (maximum 3g in 24 hours).',
            'ORS sachets (WHO formula) dissolved in clean boiled water.'
          ]
        },
        {
          heading: 'Red Flag Warning Signs',
          icon: 'alert',
          subtext: 'Seek immediate clinical care if you notice:',
          items: [
            'Persistent high-grade fever (>102°F) for over 3 consecutive days.',
            'Stiff neck, severe photophobia, or mental confusion.',
            'Shortness of breath or blue-tinged lips.'
          ]
        }
      ],
      followUps: [
        'What is the safest way to bring down a high fever fast?',
        'How often can I safely take Paracetamol 650mg?'
      ]
    };
  }

  // 6. Cough / Cold / Pharyngitis
  if (text.includes('cough') || text.includes('khansi') || text.includes('kemmu') || text.includes('cold') || text.includes('throat') || text.includes('gale')) {
    return {
      conditionTitle: 'Upper Respiratory Tract Infection & Pharyngitis',
      conditionSlug: 'cough',
      detectedLang: text.includes('khansi') || text.includes('gale') ? 'Hinglish (Hindi)' : text.includes('kemmu') ? 'Kanglish (Kannada)' : 'English',
      isVernacular: text.includes('khansi') || text.includes('kemmu') || text.includes('gale'),
      answer: 'Acute cough and pharyngeal irritation are commonly caused by viral respiratory infections or allergic airway irritation. Supportive care and mucosal hydration promote rapid recovery.',
      sections: [
        {
          heading: 'Care Guidance & Home Remedies',
          icon: 'home',
          items: [
            'Warm salt-water gargles: 1/2 teaspoon salt in warm water, 3 times daily.',
            'Steam inhalation for 10 minutes twice daily to thin airway secretions.',
            'Warm ginger, honey, and herbal teas to coat inflamed mucosal membranes.'
          ]
        },
        {
          heading: 'Recommended Over-The-Counter Options',
          icon: 'pill',
          items: [
            'Cetirizine 10mg at bedtime for allergic sneezing and runny nose.',
            'Paracetamol 650mg for associated low-grade fever or throat discomfort.',
            'Soothing throat lozenges containing amylmetacresol.'
          ]
        },
        {
          heading: 'Red Flag Warning Signs',
          icon: 'alert',
          subtext: 'Seek immediate clinical care if you observe:',
          items: [
            'Difficulty breathing or noisy stridor breathing.',
            'Coughing up blood or rust-colored sputum.',
            'Inability to swallow fluids or own saliva due to severe throat swelling.'
          ]
        }
      ],
      followUps: [
        'Why are antibiotics ineffective for common viral colds?',
        'What natural remedies soothe dry night-time coughing?'
      ]
    };
  }

  // 7. Stomach / GI Upset
  if (text.includes('stomach') || text.includes('pet') || text.includes('hotte') || text.includes('vomit') || text.includes('ulti') || text.includes('diarrhea') || text.includes('dast')) {
    return {
      conditionTitle: 'Acute Gastrointestinal Upset & Gastroenteritis',
      conditionSlug: 'stomach',
      detectedLang: text.includes('pet') || text.includes('ulti') || text.includes('dast') ? 'Hinglish (Hindi)' : 'English',
      isVernacular: text.includes('pet') || text.includes('ulti') || text.includes('dast'),
      answer: 'Digestive upset and stomach discomfort typically indicate acute gastroenteritis, food intolerance, or acid reflux. Resting your digestive tract while maintaining hydration is key.',
      sections: [
        {
          heading: 'Care Guidance & Home Remedies',
          icon: 'home',
          items: [
            'Follow the BRAT diet (Bananas, Rice, Applesauce, Toast) once nausea subsides.',
            'Sip Oral Rehydration Salts (ORS) solution continuously in small mouthfuls.',
            'Avoid dairy, fatty foods, spicy seasonings, and caffeine for 48 hours.'
          ]
        },
        {
          heading: 'Recommended Over-The-Counter Options',
          icon: 'pill',
          items: [
            'WHO-formula ORS sachets dissolved in clean boiled-and-cooled water.',
            'Antacid gel (Magaldrate + Simethicone) for burning epigastric acidity.',
            'Probiotic capsules to help restore healthy gut microbiota.'
          ]
        },
        {
          heading: 'Red Flag Warning Signs',
          icon: 'alert',
          subtext: 'Seek immediate clinical care if you notice:',
          items: [
            'Severe dehydration: sunken eyes, dry mouth, no urination for >8 hours.',
            'High fever accompanied by bloody stools (dysentery).',
            'Severe localized pain in the lower right abdomen (appendicitis concern).'
          ]
        }
      ],
      followUps: [
        'How do I properly prepare and drink ORS for stomach upset?',
        'When is it safe to resume normal home-cooked meals?'
      ]
    };
  }

  // Default dynamic synthesizer referencing the query
  const cleanSnippet = query.replace(/[\?\.!]/g, '').trim();
  return {
    conditionTitle: `Clinical Assessment for "${cleanSnippet}"`,
    conditionSlug: 'general',
    detectedLang: 'English',
    isVernacular: false,
    answer: `Thank you for sharing your health query regarding "${cleanSnippet}". When evaluating symptoms like these, clinical best practice focuses on identifying triggers, resting affected systems, and monitoring for red flags that warrant physician evaluation.`,
    sections: [
      {
        heading: 'Care Guidance & Home Remedies',
        icon: 'home',
        items: [
          'Maintain adequate hydration: drink 2 to 3 liters of water and electrolyte fluids daily.',
          'Record daily vitals and symptom changes in your health log.',
          'Get 7 to 8 hours of uninterrupted rest to support cellular recovery.'
        ]
      },
      {
        heading: 'Recommended Over-The-Counter Options',
        icon: 'pill',
        items: [
          'Paracetamol 650mg may be used for general aches or mild discomfort.',
          'Antacid liquids or oral rehydration salts for gastrointestinal distress.',
          'Always consult a physician before initiating any prescription treatment.'
        ]
      },
      {
        heading: 'Red Flag Warning Signs',
        icon: 'alert',
        subtext: 'Seek immediate medical attention if you notice:',
        items: [
          'Sudden chest pressure, acute breathlessness, or loss of consciousness.',
          'High fever failing to reduce after 48 hours.',
          'Sudden severe intractable pain or neurological changes.'
        ]
      }
    ],
    followUps: [
      'What additional symptoms should I watch out for?',
      'When should I schedule a tele-consultation with a doctor?'
    ]
  };
}

/* ─── Rendered AI message card ─── */
function AssistantMessage({ message, isLatest, onSelectPrompt }) {
  const hasSections = message.sections && message.sections.length > 0;

  return (
    <div
      className={`flex items-start gap-3 ${isLatest ? 'animate-slideIn' : ''}`}
    >
      {/* Avatar */}
      <div className="w-8 h-8 rounded-xl bg-blue-600/20 border border-blue-500/25 flex items-center justify-center shrink-0 mt-0.5">
        <Bot className="w-4 h-4 text-blue-400" />
      </div>

      <div className="flex-1 min-w-0 max-w-[88%]">
        {/* Clean metadata header */}
        <div className="flex items-center gap-2 mb-2 text-xs">
          <span className="font-semibold text-blue-400">
            {message.conditionTitle || "Clinical Assessment"}
          </span>
          {message.detectedLang && (
            <span className="text-[10px] text-slate-400 px-1.5 py-0.5 rounded bg-slate-800/80">
              {message.detectedLang}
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

        {/* Narrative / Doctor Answer */}
        {message.answer && (
          <div className="text-sm text-slate-200 leading-relaxed mb-3 bg-slate-900/60 border border-slate-800/80 rounded-xl p-3.5 shadow-sm">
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

        {/* Suggested Interactive Follow-up Questions */}
        {message.followUps && message.followUps.length > 0 && (
          <div className="mt-3.5 pt-3 border-t border-slate-800/80">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-400 mb-2">
              <Sparkles className="w-3.5 h-3.5 text-amber-400" />
              <span>Suggested Follow-up Questions:</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {message.followUps.map((q, qi) => (
                <button
                  key={qi}
                  type="button"
                  onClick={() => onSelectPrompt && onSelectPrompt(q)}
                  className="text-left px-2.5 py-1.5 rounded-lg bg-slate-900/90 hover:bg-slate-800 border border-slate-800 hover:border-blue-500/40 text-xs text-blue-300 hover:text-white transition group flex items-center gap-1.5"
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
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    },
  ]);

  const [inputMessage, setInputMessage] = useState('');
  const [pincode, setPincode] = useState('560001');
  const [loading, setLoading] = useState(false);
  const [surgeAlert, setSurgeAlert] = useState(null);
  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, loading]);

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
      text: query,
      pincode,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    setMessages((prev) => [...prev, userMsg]);
    setInputMessage('');
    setLoading(true);

    try {
      const res = await fetch('http://localhost:8080/api/chat/message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: query, pincode, userId: 'patient-web' }),
      });

      if (!res.ok) {
        throw new Error(`Server returned HTTP ${res.status}`);
      }

      const data = await res.json();

      const botMsg = {
        id: `bot-${Date.now()}`,
        sender: 'assistant',
        answer: data.answer,
        conditionTitle: data.condition_title || data.condition,
        sections: data.sections || null,
        followUps: data.followUps || [],
        ragTelemetry: data.rag_telemetry || null,
        disclaimer: data.disclaimer || null,
        detectedLang: data.detected_language,
        detectedCondition: data.detected_condition,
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
          answer: fallback.answer,
          conditionTitle: fallback.conditionTitle,
          sections: fallback.sections,
          followUps: fallback.followUps || [],
          disclaimer: '⚠️ MANDATORY DISCLAIMER: AI clinical support guidance in resilient offline mode. Please consult a licensed physician or visit an emergency room if severe symptoms develop.',
          detectedLang: fallback.detectedLang,
          detectedCondition: fallback.conditionSlug,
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
            <span className="text-slate-400">Region:</span>
            <select
              value={pincode}
              onChange={(e) => setPincode(e.target.value)}
              className="bg-transparent text-white font-mono text-xs focus:outline-none cursor-pointer"
            >
              <option value="560001">560001 · Bangalore Central</option>
              <option value="560038">560038 · Indira Nagar</option>
              <option value="560034">560034 · Koramangala</option>
              <option value="560085">560085 · Banashankari</option>
            </select>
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
                placeholder="Describe symptoms in Hindi, Kannada or English…"
                className="flex-1 bg-slate-900 border border-slate-800 rounded-xl px-4 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500/60 transition"
              />
              <button
                type="submit"
                disabled={loading || !inputMessage.trim()}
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
