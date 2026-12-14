"""
AI Intelligence Microservice (FastAPI)
Hosts the Multilingual Medical Chatbot, Disease Prediction, and Triage Engine.
"""

import os
import re
import sys
import json
import asyncio
import requests
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from typing import List, Dict, Optional, Any
from dotenv import load_dotenv

# Ensure modules directory is importable
current_dir = os.path.dirname(os.path.abspath(__file__))
project_root = os.path.abspath(os.path.join(current_dir, "../.."))
modules_dir = os.path.join(project_root, "modules")
if modules_dir not in sys.path:
    sys.path.insert(0, modules_dir)

load_dotenv(os.path.join(project_root, ".env"))

# Import from Module 4
from multilingual_chatbot import LanguageDetector, MedicalRAGEngine, ChatbotResponder, RegionalTagger

app = FastAPI(
    title="Smart Telehealth AI Intelligence Service",
    description="Multilingual RAG Chatbot, Symptom Predictor, and Clinical Triaging Engine",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Initialize AI Components
language_detector = LanguageDetector()
rag_engine = MedicalRAGEngine()
responder = ChatbotResponder()

BACKEND_API_URL = os.getenv("BACKEND_API_URL", "http://localhost:8080")

class ChatRequest(BaseModel):
    question: str
    user_id: Optional[str] = "user-anon"
    pincode: Optional[str] = "560001"

class ChatResponse(BaseModel):
    answer: str
    detected_language: str
    detected_script: str
    english_translation: str
    context: List[str]
    detected_condition: str
    pincode: str

class TriageRequest(BaseModel):
    transcript: str = ""
    vitals: Optional[Dict[str, Any]] = None
    symptoms: Optional[List[str]] = None

class TriageResponse(BaseModel):
    severity: str
    summary: str
    recommendedUrgencyHours: int
    rationale: str

class ScribeExtractRequest(BaseModel):
    transcript: str
    vitals: Optional[Dict[str, Any]] = None

class PrescriptionItem(BaseModel):
    medicine: str
    dosage: str
    frequency: str
    duration: str
    instructions: str

class ScribeExtractResponse(BaseModel):
    symptoms: List[str]
    diagnosis: List[str]
    prescription: List[PrescriptionItem]
    vitals: Dict[str, str]
    triage: TriageResponse

SCHEDULE_X_DRUGS = {
    "alprazolam", "diazepam", "lorazepam", "clonazepam", "zolpidem",
    "morphine", "codeine", "tramadol", "oxycodone", "fentanyl",
    "ketamine", "methylphenidate", "pethidine", "buprenorphine", "pentazocine",
}

def _extract_vitals_from_text(text: str, provided_vitals: Optional[Dict[str, Any]] = None) -> Dict[str, str]:
    provided = provided_vitals or {}
    bp_match = re.search(r"\b(\d{2,3}/\d{2,3}(?:\s*mmHg)?)\b", text, re.I)
    temp_match = re.search(r"\b(\d{2,3}(?:\.\d)?\s*°?\s*[FC])\b", text, re.I)
    spo2_match = re.search(r"\b(?:spo2|o2\s*sat|oxygen\s*saturation|saturation)\s*[:=]?\s*(\d{2,3})\s*%", text, re.I)
    pulse_match = (
        re.search(r"\bpulse(?:\s+is)?\s*[:=]?\s*(\d{2,3})\s*(?:bpm)?\b", text, re.I)
        or re.search(r"\b(\d{2,3})\s*bpm\b", text, re.I)
    )

    bp = str(provided.get("bloodPressure") or provided.get("bp") or (bp_match.group(1) if bp_match else "")).strip()
    temp = str(provided.get("temperature") or provided.get("temp") or (temp_match.group(1) if temp_match else "")).strip()
    raw_pulse = str(provided.get("pulse") or (pulse_match.group(1) if pulse_match else "")).strip()
    raw_spo2 = str(provided.get("spo2") or (spo2_match.group(1) if spo2_match else "")).strip()

    pulse = f"{raw_pulse} bpm" if raw_pulse and "bpm" not in raw_pulse.lower() else raw_pulse
    spo2 = f"{raw_spo2}%" if raw_spo2 and "%" not in raw_spo2 else raw_spo2

    return {
        "bloodPressure": bp,
        "pulse": pulse,
        "temperature": temp,
        "spo2": spo2,
    }

def _has_unnegated_keyword(lower_text: str, keywords: List[str]) -> bool:
    for kw in keywords:
        pattern = rf"(?<!no\s)(?<!not\s)(?<!without\s)(?<!denies\s)\b{re.escape(kw)}\b"
        if re.search(pattern, lower_text):
            return True
    return False

def _classify_triage(transcript: str, vitals: Optional[Dict[str, str]] = None, symptoms: Optional[List[str]] = None) -> TriageResponse:
    combined_parts = [transcript]
    if symptoms:
        combined_parts.append(" ".join(symptoms))
    lower = " ".join(combined_parts).lower()
    merged_vitals = _extract_vitals_from_text(transcript, vitals)

    # Check numeric vitals thresholds
    spo2_num = None
    spo2_digits = re.search(r"(\d{2,3})", merged_vitals.get("spo2", ""))
    if spo2_digits:
        spo2_num = int(spo2_digits.group(1))

    temp_f = None
    temp_match = re.search(r"(\d{2,3}(?:\.\d+)?)\s*°?\s*([FC])?", merged_vitals.get("temperature", ""), re.I)
    if temp_match:
        val = float(temp_match.group(1))
        unit = (temp_match.group(2) or "F").upper()
        temp_f = (val * 9 / 5 + 32) if unit == "C" else val

    systolic = None
    bp_digits = re.search(r"(\d{2,3})\s*/\s*(\d{2,3})", merged_vitals.get("bloodPressure", ""))
    if bp_digits:
        systolic = int(bp_digits.group(1))

    pulse_num = None
    pulse_digits = re.search(r"(\d{2,3})", merged_vitals.get("pulse", ""))
    if pulse_digits:
        pulse_num = int(pulse_digits.group(1))

    critical_keywords = [
        "chest pain", "chhati mein dard", "ede novu", "heart attack", "angina",
        "stroke", "facial droop", "slurred speech", "one-sided weakness", "lakwa", "pakshaghata",
        "anaphylaxis", "throat swelling", "tongue swelling", "cannot breathe", "can't breathe",
        "saas nahi", "usiru", "unconscious", "unresponsive", "bleeding profusely",
        "heavy bleeding", "severe hemorrhage", "cyanosis", "cardiac arrest",
    ]
    high_keywords = [
        "high fever", "tez bukhar", "theevra jwara", "fracture", "blood", "khoon", "raktha",
        "severe pain", "disoriented", "dehydrated", "dengue", "platelet", "shortness of breath",
        "breathing difficulty", "wheezing", "asthma attack", "blunt trauma",
    ]
    medium_keywords = [
        "fever", "bukhar", "jwara", "cough", "khansi", "kemmu", "rash", "vomiting",
        "ulti", "vamana", "infection", "headache", "sar dard", "tale novu", "diarrhea", "dast",
    ]

    if (
        _has_unnegated_keyword(lower, critical_keywords)
        or (spo2_num is not None and spo2_num < 90)
        or (systolic is not None and (systolic >= 180 or systolic < 90))
    ):
        severity = "Critical"
        hours = 1
        rationale = "Critical emergency symptoms or life-threatening vital markers detected; immediate 108/112 emergency care required."
    elif (
        _has_unnegated_keyword(lower, high_keywords)
        or (spo2_num is not None and spo2_num < 93)
        or (temp_f is not None and temp_f >= 103.0)
        or (systolic is not None and systolic >= 160)
        or (pulse_num is not None and (pulse_num >= 130 or pulse_num <= 45))
    ):
        severity = "High"
        hours = 4
        rationale = "Urgent symptoms or abnormal physiological vitals requiring prompt clinical evaluation within 4 hours."
    elif _has_unnegated_keyword(lower, medium_keywords):
        severity = "Medium"
        hours = 24
        rationale = "Active symptomatic condition with stable vital markers; routine physician follow-up within 24 hours."
    else:
        severity = "Low"
        hours = 48
        rationale = "Mild localized symptoms with reassuring vitals; standard self-care and routine monitoring."

    return TriageResponse(
        severity=severity,
        summary=f"Case triaged as {severity} severity ({hours}h urgency window).",
        recommendedUrgencyHours=hours,
        rationale=rationale,
    )

def _heuristic_scribe_extract(transcript: str, provided_vitals: Optional[Dict[str, Any]] = None) -> ScribeExtractResponse:
    symptom_catalog = [
        "high fever", "fever", "bukhar", "jwara", "dry cough", "cough", "khansi", "kemmu",
        "body aches", "headache", "sar dard", "tale novu", "scratchy throat", "sore throat",
        "fatigue", "chills", "shortness of breath", "chest pain", "nausea", "vomiting",
        "diarrhea", "abdominal pain", "skin rash", "dizziness", "weakness",
    ]
    lower = transcript.lower()
    symptoms = []
    for s in symptom_catalog:
        if re.search(rf"\b{re.escape(s)}\b", lower):
            formatted = s.title()
            if formatted not in symptoms:
                symptoms.append(formatted)
    if not symptoms:
        symptoms = ["General clinical discomfort"]

    diagnosis = []
    diag_match = re.search(r"(?:diagnosing|diagnosis|assessment|diagnosed with)\s*[:\-]?\s*([^\.\n]+)", transcript, re.I)
    if diag_match and len(diag_match.group(1).strip()) > 3:
        diagnosis.append(diag_match.group(1).strip())
    elif "dengue" in lower:
        diagnosis.append("Suspected Dengue Viral Infection")
    elif any(k in lower for k in ["gastritis", "acidity", "gerd", "acid reflux"]):
        diagnosis.append("Acute Gastritis / Acid Reflux")
    elif any(k in lower for k in ["fever", "cough", "throat", "bukhar", "jwara"]):
        diagnosis.append("Acute Upper Respiratory Tract Infection (Viral)")
    else:
        diagnosis.append("General Outpatient Clinical Assessment")

    drug_catalog = [
        (r"paracetamol|dolo|calpol", "Paracetamol", "650mg", "Three times daily (TDS)", "3 days", "After meals"),
        (r"cetirizine|zyrtec", "Cetirizine", "10mg", "Once daily (OD)", "5 days", "At bedtime"),
        (r"amoxicillin|amoxil", "Amoxicillin", "500mg", "Three times daily (TDS)", "5 days", "After meals"),
        (r"azithromycin|zithromax", "Azithromycin", "500mg", "Once daily (OD)", "3 days", "1 hour before food"),
        (r"pantoprazole|pan 40", "Pantoprazole", "40mg", "Once daily (OD)", "7 days", "Before breakfast"),
        (r"saline", "Saline Nasal Spray", "2 puffs", "Twice daily (BD)", "5 days", "Both nostrils"),
        (r"ors|electral", "ORS Electral Sachets", "1 sachet", "As needed (SOS)", "3 days", "Dissolve in 1L water"),
    ]
    prescription: List[PrescriptionItem] = []
    for pattern, med, dose, freq, dur, inst in drug_catalog:
        if re.search(pattern, lower) and not any(sx in med.lower() for sx in SCHEDULE_X_DRUGS):
            prescription.append(PrescriptionItem(medicine=med, dosage=dose, frequency=freq, duration=dur, instructions=inst))

    if not prescription:
        prescription.append(
            PrescriptionItem(medicine="Paracetamol", dosage="650mg", frequency="Three times daily (TDS)", duration="3 days", instructions="After meals if febrile")
        )

    vitals = _extract_vitals_from_text(transcript, provided_vitals)
    triage = _classify_triage(transcript, vitals, symptoms)

    return ScribeExtractResponse(
        symptoms=symptoms,
        diagnosis=diagnosis,
        prescription=prescription,
        vitals=vitals,
        triage=triage,
    )

@app.get("/")
def health_check():
    return {
        "status": "healthy",
        "service": "ai-intelligence-service",
        "version": "1.0.0",
    }

@app.post("/chat", response_model=ChatResponse)
async def chat_endpoint(req: ChatRequest):
    """
    Multilingual Chatbot Pipeline:
    1. Detect language / script via Groq LLaMA 3.1
    2. Extract clinical condition and pincode (for Regional Pharmacy Surge Detection)
    3. Retrieve medical knowledge from Pinecone
    4. Generate empathetic vernacular response with Google Gemini / Groq
    5. Asynchronously notify backend API to log query for surge monitoring
    """
    try:
        # Step 1: Detect language & translate to English if vernacular
        lang_meta = language_detector.analyze_query(req.question)
        search_query = lang_meta.get("english_translation", req.question)

        # Step 2: Tag condition & pincode
        condition = RegionalTagger.extract_condition(search_query)
        pincode = RegionalTagger.extract_pincode(req.question, req.pincode)

        # Step 3: Retrieve relevant context
        context_docs = rag_engine.retrieve_context(search_query)

        # Step 4: Generate response
        answer = responder.generate_response(req.question, lang_meta, context_docs)

        # Step 5: Notify backend to log query for Module 5 Pharmacy Surge Alert (non-blocking)
        try:
            await asyncio.to_thread(
                requests.post,
                f"{BACKEND_API_URL}/api/pharmacy/log-query",
                json={
                    "queryText": req.question,
                    "condition": condition,
                    "pincode": pincode,
                    "language": lang_meta.get("detected_language", "English"),
                    "userId": req.user_id,
                },
                timeout=3,
            )
        except Exception as e:
            print(f"[AI Service] Background backend query logging notice: {e}")

        return ChatResponse(
            answer=answer,
            detected_language=lang_meta.get("detected_language", "English"),
            detected_script=lang_meta.get("detected_script", "English"),
            english_translation=search_query,
            context=context_docs,
            detected_condition=condition,
            pincode=pincode,
        )
    except Exception as err:
        print(f"[AI Service] Chat error: {err}")
        raise HTTPException(status_code=500, detail=str(err))

@app.post("/triage", response_model=TriageResponse)
async def triage_endpoint(req: TriageRequest):
    """
    Analyzes consultation transcript, vitals, and multilingual symptoms and returns 4-tier triage severity.
    """
    transcript = (req.transcript or "").strip()
    if not transcript and not req.vitals and not req.symptoms:
        raise HTTPException(status_code=400, detail="Transcript is required")

    return _classify_triage(transcript, req.vitals, req.symptoms)

@app.post("/scribe/extract", response_model=ScribeExtractResponse)
async def scribe_extract_endpoint(req: ScribeExtractRequest):
    """
    Extracts structured clinical entities (symptoms, diagnosis, prescription, vitals, 4-tier triage)
    from a consultation transcript with Schedule X narcotic exclusion.
    """
    transcript = (req.transcript or "").strip()
    if not transcript:
        raise HTTPException(status_code=400, detail="Transcript is required")

    return _heuristic_scribe_extract(transcript, req.vitals)
