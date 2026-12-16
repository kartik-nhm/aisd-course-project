'use client';

import React, { useState, useEffect, useCallback, Suspense } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useCopilot } from '@/lib/copilot-context';
import { useAuth } from '@/lib/auth-context';

function safeAttrEscape(val) {
  const str = String(val || '');
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(str);
  }
  return str.replace(/["\\]/g, '\\$&');
}

function findTargetElement(agentId, entityId) {
  if (typeof document === 'undefined' || !agentId) return null;
  const escapedId = safeAttrEscape(agentId);
  if (entityId) {
    const escapedEntity = safeAttrEscape(entityId);
    const exact = document.querySelector(
      `[data-agent-id="${escapedId}"][data-agent-entity-id="${escapedEntity}"]`
    );
    if (exact) return exact;
  }
  return document.querySelector(`[data-agent-id="${escapedId}"]`);
}

function isElementVisible(el) {
  if (!el || typeof window === 'undefined') return false;
  if (el.offsetWidth <= 0 && el.offsetHeight <= 0 && el.getClientRects().length === 0) {
    return false;
  }
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function serializeRect(rect) {
  return {
    x: Math.round(rect.left),
    y: Math.round(rect.top),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
    top: Math.round(rect.top),
    left: Math.round(rect.left),
    right: Math.round(rect.right),
    bottom: Math.round(rect.bottom),
  };
}

function scanAgentElements() {
  if (typeof document === 'undefined') return [];
  const nodes = Array.from(document.querySelectorAll('[data-agent-id]'));
  const results = [];
  let mark = 1;

  for (const el of nodes) {
    if (!isElementVisible(el)) continue;
    const rect = el.getBoundingClientRect();
    const agentId = el.getAttribute('data-agent-id') || '';
    const entityId = el.getAttribute('data-agent-entity-id') || null;
    const action = el.getAttribute('data-agent-action') || null;
    const risk = el.getAttribute('data-agent-risk') || 'read';
    const label =
      el.getAttribute('data-agent-label') ||
      el.getAttribute('aria-label') ||
      (el.textContent || '').trim().slice(0, 60) ||
      agentId;
    const disabled = Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true');

    results.push({
      mark,
      agentId,
      entityId,
      action,
      risk,
      label,
      disabled,
      rect: serializeRect(rect),
    });
    mark += 1;
  }

  return results;
}

function AgentAnnotatorOverlayInner() {
  const pathname = usePathname() || '/';
  const searchParams = useSearchParams();
  const { user } = useAuth();
  const {
    spotlightAgentId,
    spotlightEntityId,
    spotlightLabel,
    spotlightRisk,
  } = useCopilot();

  const [spotlightRect, setSpotlightRect] = useState(null);
  const [somEnabled, setSomEnabled] = useState(false);
  const [somElements, setSomElements] = useState([]);

  // Check ?som_debug=1 or localStorage.som_debug === '1'
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const queryFlag = searchParams?.get('som_debug') === '1';
    let lsFlag = false;
    try {
      lsFlag = window.localStorage.getItem('som_debug') === '1';
    } catch {
      lsFlag = false;
    }
    setSomEnabled(Boolean(queryFlag || lsFlag));
  }, [searchParams, pathname]);

  // Spotlight Ring: find element, scroll into view, track rect on scroll/resize
  useEffect(() => {
    if (!spotlightAgentId) {
      setSpotlightRect(null);
      return;
    }

    let rafId = null;
    const targetEl = findTargetElement(spotlightAgentId, spotlightEntityId);
    if (targetEl && typeof targetEl.scrollIntoView === 'function') {
      try {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
      } catch {
        targetEl.scrollIntoView();
      }
    }

    const syncRect = () => {
      const el = findTargetElement(spotlightAgentId, spotlightEntityId);
      if (!el || !isElementVisible(el)) {
        setSpotlightRect(null);
        return;
      }
      setSpotlightRect(serializeRect(el.getBoundingClientRect()));
    };

    syncRect();
    const timer = setTimeout(syncRect, 320);

    const handleViewportChange = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(syncRect);
    };

    window.addEventListener('scroll', handleViewportChange, true);
    window.addEventListener('resize', handleViewportChange);

    return () => {
      clearTimeout(timer);
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', handleViewportChange, true);
      window.removeEventListener('resize', handleViewportChange);
    };
  }, [spotlightAgentId, spotlightEntityId, pathname]);

  const refreshSomManifest = useCallback(() => {
    if (!somEnabled) return [];
    const scanned = scanAgentElements();
    setSomElements(scanned);
    return scanned;
  }, [somEnabled]);

  // Set-of-Mark Overlay & window.__TELEHEALTH_UI_MANIFEST__()
  useEffect(() => {
    if (typeof window === 'undefined') return;

    if (!somEnabled) {
      setSomElements([]);
      if (window.__TELEHEALTH_UI_MANIFEST__) {
        delete window.__TELEHEALTH_UI_MANIFEST__;
      }
      return;
    }

    window.__TELEHEALTH_UI_MANIFEST__ = () => ({
      route: pathname,
      role: user?.role || 'guest',
      elements: scanAgentElements(),
    });

    let debounceTimer = null;
    const scheduleScan = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        refreshSomManifest();
      }, 80);
    };

    refreshSomManifest();

    const observer = new MutationObserver(scheduleScan);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-agent-id', 'data-agent-entity-id', 'disabled', 'class'],
    });

    window.addEventListener('scroll', scheduleScan, true);
    window.addEventListener('resize', scheduleScan);

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      observer.disconnect();
      window.removeEventListener('scroll', scheduleScan, true);
      window.removeEventListener('resize', scheduleScan);
      if (window.__TELEHEALTH_UI_MANIFEST__) {
        delete window.__TELEHEALTH_UI_MANIFEST__;
      }
    };
  }, [somEnabled, pathname, user?.role, refreshSomManifest]);

  const isClinicalSign = spotlightRisk === 'clinical-sign';
  const isWrite = spotlightRisk === 'write';

  return (
    <div className="pointer-events-none fixed inset-0 z-[70]" aria-hidden="true">
      {/* Spotlight Confirmation Ring */}
      {spotlightRect && (
        <div
          style={{
            position: 'fixed',
            top: `${Math.max(0, spotlightRect.top - 5)}px`,
            left: `${Math.max(0, spotlightRect.left - 5)}px`,
            width: `${spotlightRect.width + 10}px`,
            height: `${spotlightRect.height + 10}px`,
          }}
          className={`rounded-xl border-2 transition-all duration-150 ${
            isClinicalSign
              ? 'border-rose-400 shadow-[0_0_0_4px_rgba(244,63,94,0.25),0_0_24px_rgba(244,63,94,0.45)] animate-pulse'
              : isWrite
              ? 'border-amber-400 shadow-[0_0_0_4px_rgba(251,191,36,0.25),0_0_20px_rgba(251,191,36,0.4)] animate-pulse'
              : 'border-cyan-400 shadow-[0_0_0_4px_rgba(34,211,238,0.25),0_0_20px_rgba(34,211,238,0.4)]'
          }`}
        >
          <div
            className={`absolute -top-7 left-0 px-2 py-0.5 rounded-md text-[10px] font-bold tracking-wide whitespace-nowrap shadow-md ${
              isClinicalSign
                ? 'bg-rose-600 text-white'
                : isWrite
                ? 'bg-amber-500 text-slate-950'
                : 'bg-cyan-500 text-slate-950'
            }`}
          >
            {spotlightLabel ||
              (isClinicalSign
                ? 'Physician Direct Click Required'
                : `Copilot Target: ${spotlightAgentId}`)}
          </div>
        </div>
      )}

      {/* Set-of-Mark (SoM) Debug Overlay (strictly gated on ?som_debug=1 or localStorage.som_debug === '1') */}
      {somEnabled &&
        somElements.map((item) => {
          const badgeStyle =
            item.risk === 'clinical-sign'
              ? 'bg-rose-600 text-white border-rose-300'
              : item.risk === 'write'
              ? 'bg-amber-500 text-slate-950 border-amber-200'
              : 'bg-cyan-500 text-slate-950 border-cyan-200';
          const boxBorder =
            item.risk === 'clinical-sign'
              ? 'border-rose-500/60'
              : item.risk === 'write'
              ? 'border-amber-400/50'
              : 'border-cyan-400/50';

          return (
            <div
              key={`${item.mark}-${item.agentId}-${item.entityId || 'single'}`}
              style={{
                position: 'fixed',
                top: `${item.rect.top}px`,
                left: `${item.rect.left}px`,
                width: `${item.rect.width}px`,
                height: `${item.rect.height}px`,
              }}
              className={`border border-dashed rounded-md ${boxBorder}`}
            >
              <span
                className={`absolute -top-2.5 -left-2 px-1.5 py-0.2 rounded text-[10px] font-mono font-extrabold border shadow ${badgeStyle}`}
              >
                [{item.mark}]
              </span>
            </div>
          );
        })}

      {somEnabled && (
        <div className="fixed bottom-3 left-3 px-2.5 py-1 rounded-lg bg-slate-900/95 border border-cyan-500/40 text-[10px] font-mono text-cyan-300 shadow-lg">
          SoM Debug Active · {somElements.length} grounded controls · window.__TELEHEALTH_UI_MANIFEST__()
        </div>
      )}
    </div>
  );
}

export default function AgentAnnotatorOverlay() {
  return (
    <Suspense fallback={null}>
      <AgentAnnotatorOverlayInner />
    </Suspense>
  );
}
