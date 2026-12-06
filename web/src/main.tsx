import React, {
  useState,
  useEffect,
  useRef,
  useCallback,
  useReducer,
} from 'react';
import { createRoot } from 'react-dom/client';

// ─── Types ───────────────────────────────────────────────────────────────────

interface LogEvent {
  timestamp: number;
  message: string;
  level: string;
  service?: string;
  correlationId?: string;
  stack?: string;
  parsed: boolean;
}

interface Diagnosis {
  title: string;
  rootCause: string;
  suggestedFix: string;
  confidence: number;
}

interface Incident {
  incidentId: string;
  service: string;
  firstSeen: string;
  lastSeen: string;
  status: 'new' | 'diagnosed';
  eventCount: number;
  events?: LogEvent[];
  diagnosis?: Diagnosis;
}

type SimScenario =
  | 'db-connection-failed'
  | 'null-pointer'
  | 'memory-oom'
  | 'rate-limit';

const SIM_SCENARIOS: { id: SimScenario; label: string }[] = [
  { id: 'db-connection-failed', label: 'DB Connection Failed' },
  { id: 'null-pointer',         label: 'Null Pointer' },
  { id: 'memory-oom',           label: 'Memory OOM' },
  { id: 'rate-limit',           label: 'Rate Limit' },
];

// ─── API ──────────────────────────────────────────────────────────────────────

const API_URL = (import.meta as any).env?.VITE_API_URL?.replace(/\/$/, '')
  || 'https://qmuauaqca1.execute-api.us-east-1.amazonaws.com';

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  try {
    const r = await fetch(`${API_URL}${path}`, init);
    if (!r.ok) {
      const errorText = await r.text().catch(() => '');
      throw new Error(`HTTP ${r.status}: ${r.statusText} ${errorText}`);
    }
    return r.json() as Promise<T>;
  } catch (err: any) {
    console.error(`API Error [${path}]:`, err);
    // Don't expose full URL in user-facing error
    const isNetworkError = err.message?.includes('NetworkError') || err.name === 'TypeError';
    if (isNetworkError) {
      throw new Error('Network error. Please check your internet connection and try again.');
    }
    throw err;
  }
}

// ─── Ouija Board Canvas ───────────────────────────────────────────────────────

const BOARD_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('');
const SPECIAL = ['YES', 'NO', 'GOODBYE'];
const ALL_TOKENS = [...BOARD_LETTERS, ...SPECIAL];

interface BoardToken {
  key: string;
  cx: number;
  cy: number;
}

function computeTokenPositions(w: number, h: number): BoardToken[] {
  const result: BoardToken[] = [];
  const rows = [
    BOARD_LETTERS.slice(0, 13),  // A–M
    BOARD_LETTERS.slice(13, 26), // N–Z
    BOARD_LETTERS.slice(26),     // 0–9
  ];

  const rowY = [h * 0.22, h * 0.42, h * 0.62];
  rows.forEach((row, ri) => {
    row.forEach((letter, ci) => {
      const cx = (w * 0.07) + ci * ((w * 0.86) / (row.length - 1));
      result.push({ key: letter, cx, cy: rowY[ri] });
    });
  });

  // Special tokens centred in bottom strip
  const specialY = h * 0.82;
  SPECIAL.forEach((s, i) => {
    const cx = w * (0.25 + i * 0.25);
    result.push({ key: s, cx, cy: specialY });
  });

  return result;
}

interface OuijaBoardProps {
  highlighted: string;    // current token the planchette is over
  onReady?: () => void;
}

function OuijaBoard({ highlighted }: OuijaBoardProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const planchetteRef = useRef({ x: 0, y: 0, tx: 0, ty: 0, animId: 0 });
  const tokensRef = useRef<BoardToken[]>([]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d')!;
    const W = canvas.width;
    const H = canvas.height;
    const tokens = tokensRef.current;
    const { x, y } = planchetteRef.current;

    ctx.clearRect(0, 0, W, H);

    // Board background
    const bgGrad = ctx.createLinearGradient(0, 0, 0, H);
    bgGrad.addColorStop(0, '#1a1208');
    bgGrad.addColorStop(1, '#0f0c08');
    ctx.fillStyle = bgGrad;
    ctx.beginPath();
    ctx.roundRect(0, 0, W, H, 12);
    ctx.fill();

    // Outer border glow
    ctx.strokeStyle = '#c9a24b';
    ctx.lineWidth = 2;
    ctx.shadowColor = '#c9a24b';
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.roundRect(2, 2, W - 4, H - 4, 11);
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Decorative arc lines
    ctx.strokeStyle = 'rgba(201,162,75,0.15)';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 3; i++) {
      ctx.beginPath();
      ctx.arc(W / 2, H * 1.6, W * (0.4 + i * 0.15), Math.PI * 1.1, Math.PI * 1.9);
      ctx.stroke();
    }

    // Header text
    ctx.font = `bold ${Math.round(H * 0.07)}px 'IM Fell English', serif`;
    ctx.fillStyle = '#c9a24b';
    ctx.textAlign = 'center';
    ctx.shadowColor = 'rgba(201,162,75,0.5)';
    ctx.shadowBlur = 8;
    ctx.fillText('OUIJA', W * 0.5, H * 0.11);
    ctx.shadowBlur = 0;

    // Moon / sun decorations
    ctx.font = `${Math.round(H * 0.09)}px serif`;
    ctx.fillStyle = 'rgba(201,162,75,0.5)';
    ctx.fillText('☽', W * 0.09, H * 0.13);
    ctx.fillText('☀', W * 0.91, H * 0.13);

    // Tokens
    tokens.forEach(tok => {
      const isHL = tok.key === highlighted;
      const isSpecial = SPECIAL.includes(tok.key);
      const r = isSpecial ? H * 0.045 : H * 0.038;

      ctx.beginPath();
      ctx.arc(tok.cx, tok.cy, r, 0, Math.PI * 2);
      if (isHL) {
        const glow = ctx.createRadialGradient(tok.cx, tok.cy, 0, tok.cx, tok.cy, r * 1.4);
        glow.addColorStop(0, '#7dffb2');
        glow.addColorStop(1, 'rgba(125,255,178,0)');
        ctx.fillStyle = glow;
        ctx.shadowColor = '#7dffb2';
        ctx.shadowBlur = 20;
      } else {
        ctx.fillStyle = isSpecial ? 'rgba(201,162,75,0.12)' : 'rgba(31,26,20,0.8)';
        ctx.shadowBlur = 0;
      }
      ctx.fill();
      ctx.strokeStyle = isHL ? '#7dffb2' : (isSpecial ? '#c9a24b' : '#2a241b');
      ctx.lineWidth = isHL ? 1.5 : 1;
      ctx.stroke();
      ctx.shadowBlur = 0;

      ctx.font = isSpecial
        ? `${Math.round(H * 0.03)}px 'IM Fell English', serif`
        : `${Math.round(H * 0.034)}px 'IM Fell English', serif`;
      ctx.fillStyle = isHL ? '#fff' : (isSpecial ? '#c9a24b' : '#7dffb2');
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(tok.key, tok.cx, tok.cy);
    });

    // Planchette
    const pr = H * 0.052;
    const pGrad = ctx.createRadialGradient(x - pr * 0.3, y - pr * 0.3, 0, x, y, pr * 1.6);
    pGrad.addColorStop(0, 'rgba(125,255,178,0.95)');
    pGrad.addColorStop(0.4, 'rgba(201,162,75,0.75)');
    pGrad.addColorStop(1, 'rgba(20,16,12,0)');

    ctx.beginPath();
    ctx.ellipse(x, y, pr, pr * 1.3, -0.3, 0, Math.PI * 2);
    ctx.fillStyle = pGrad;
    ctx.shadowColor = '#7dffb2';
    ctx.shadowBlur = 25;
    ctx.fill();
    ctx.shadowBlur = 0;

    // Eye hole
    ctx.beginPath();
    ctx.arc(x, y, pr * 0.3, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.strokeStyle = '#7dffb2';
    ctx.lineWidth = 1;
    ctx.fill();
    ctx.stroke();
  }, [highlighted]);

  // Animation loop for smooth planchette glide
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const W = canvas.width;
    const H = canvas.height;
    const tokens = computeTokenPositions(W, H);
    tokensRef.current = tokens;

    // Init planchette to centre
    const p = planchetteRef.current;
    if (p.x === 0) {
      p.x = W / 2;
      p.y = H * 0.5;
      p.tx = p.x;
      p.ty = p.y;
    }

    // Move target to highlighted token
    const tok = tokens.find(t => t.key === highlighted);
    if (tok) {
      p.tx = tok.cx;
      p.ty = tok.cy;
    }

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const step = () => {
      if (reduced) {
        p.x = p.tx;
        p.y = p.ty;
      } else {
        p.x += (p.tx - p.x) * 0.045;
        p.y += (p.ty - p.y) * 0.045;
      }
      draw();
      p.animId = requestAnimationFrame(step);
    };
    p.animId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(p.animId);
  }, [highlighted, draw]);

  // Resize observer
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const obs = new ResizeObserver(entries => {
      for (const e of entries) {
        const { width, height } = e.contentRect;
        canvas.width = Math.round(width);
        canvas.height = Math.round(height);
        tokensRef.current = computeTokenPositions(canvas.width, canvas.height);
        draw();
      }
    });
    obs.observe(canvas.parentElement!);
    return () => obs.disconnect();
  }, [draw]);

  return (
    <canvas
      ref={canvasRef}
      style={{ width: '100%', height: '100%', display: 'block', borderRadius: 10 }}
      aria-label="Ouija séance board with planchette"
      role="img"
    />
  );
}

// ─── Spelling hook ────────────────────────────────────────────────────────────

function useSpelling(text: string, charDelay: number = 120) {
  const [displayed, setDisplayed] = useState('');
  const [currentToken, setCurrentToken] = useState('');
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!text) { setDisplayed(''); setCurrentToken(''); return; }

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) { setDisplayed(text); return; }

    setDisplayed('');
    setCurrentToken('');

    let i = 0;
    const spell = () => {
      if (i >= text.length) return;
      const ch = text[i++];
      setDisplayed(prev => prev + ch);

      // Try multi-char tokens (YES, NO, GOODBYE) then single char
      const upper = ch.toUpperCase();
      const token = ALL_TOKENS.find(t => t === upper) ?? '';
      setCurrentToken(token);

      timeoutRef.current = setTimeout(spell, charDelay + Math.random() * 60);
    };
    timeoutRef.current = setTimeout(spell, 400);
    return () => { if (timeoutRef.current) clearTimeout(timeoutRef.current); };
  }, [text, charDelay]);

  return { displayed, currentToken };
}

// ─── Incident Detail Panel ────────────────────────────────────────────────────

function IncidentDetail({ incident, onClose, onDiagnose, diagnosing }: {
  incident: Incident;
  onClose: () => void;
  onDiagnose: (id: string) => void;
  diagnosing: boolean;
}) {
  const levelColor: Record<string, string> = {
    ERROR: '#ff6b6b',
    FATAL: '#ff3333',
    WARN:  '#ffa94d',
    INFO:  '#7dffb2',
  };

  return (
    <div style={styles.modal} role="dialog" aria-modal="true" aria-label="Incident detail">
      <div style={styles.modalInner}>
        <div style={styles.modalHeader}>
          <span style={{ color: '#7dffb2', fontFamily: "'IM Fell English', serif", fontSize: '1.2rem' }}>
            {incident.service}
          </span>
          <span style={{ ...styles.badge, background: incident.status === 'diagnosed' ? '#1b3a2b' : '#3a2a1b' }}>
            {incident.status.toUpperCase()}
          </span>
          <button onClick={onClose} style={styles.closeBtn} aria-label="Close">✕</button>
        </div>

        <div style={styles.metaRow}>
          <span>First: {new Date(incident.firstSeen).toLocaleString()}</span>
          <span>Last: {new Date(incident.lastSeen).toLocaleString()}</span>
          <span>{incident.eventCount} event{incident.eventCount !== 1 ? 's' : ''}</span>
        </div>

        {incident.diagnosis && (
          <div style={styles.diagBox}>
            <div style={styles.diagTitle}>{incident.diagnosis.title}</div>
            <div style={styles.diagRow}><strong>Root cause:</strong> {incident.diagnosis.rootCause}</div>
            <div style={styles.diagRow}><strong>Fix:</strong> {incident.diagnosis.suggestedFix}</div>
            <div style={styles.diagRow}>
              <strong>Confidence:</strong>{' '}
              <span style={{ color: incident.diagnosis.confidence >= 0.7 ? '#7dffb2' : '#ffa94d' }}>
                {(incident.diagnosis.confidence * 100).toFixed(0)}%
              </span>
            </div>
          </div>
        )}

        <div style={{ marginBottom: '0.75rem', color: '#c9a24b', fontSize: '0.85rem' }}>Log Events</div>
        <div style={styles.eventList}>
          {incident.events && incident.events.length > 0 ? (
            incident.events.map((e, i) => (
              <div key={i} style={styles.eventRow}>
                <span style={{ color: levelColor[e.level] ?? '#c9a24b', minWidth: 50, fontWeight: 'bold' }}>
                  {e.level}
                </span>
                <span style={{ color: '#888', fontSize: '0.75rem', minWidth: 80 }}>
                  {new Date(e.timestamp).toLocaleTimeString()}
                </span>
                <span style={{ flex: 1, wordBreak: 'break-word' }}>{e.message}</span>
              </div>
            ))
          ) : (
            <div style={{ color: '#666', fontSize: '0.85rem' }}>
              No event details loaded. Click the incident card to load full details.
            </div>
          )}
        </div>

        {incident.status === 'new' && (
          <button
            onClick={() => onDiagnose(incident.incidentId)}
            disabled={diagnosing}
            style={{ ...styles.btn, marginTop: '1rem', opacity: diagnosing ? 0.6 : 1 }}
          >
            {diagnosing ? 'Consulting spirits…' : '🔮 Ask the Spirits'}
          </button>
        )}
      </div>
    </div>
  );
}

// ─── Info Banner ────────────────────────────────────────────────────────────────
  // A simple banner to display notifications or information with a close button.
  interface InfoBannerProps {
    title: string;
    message: string;
    onClose?: () => void;
  }

  function InfoBanner({ title, message, onClose }: InfoBannerProps) {
    return (
      <div
        style={{
          ...styles.infoBanner,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '1rem',
        }}
        onClick={onClose}
      >
        <div>
          <strong>{title}:</strong> {message}
        </div>
        {onClose && (
          <button
            style={{
              ...styles.btnSm,
              background: 'transparent',
              borderColor: '#7dffb2',
              color: '#7dffb2',
            }}
            onClick={onClose}
            aria-label="Close info banner"
          >
            ✕
          </button>
        )}
      </div>
    );
  }

function SimulatePanel({ onClose, onSimulated }: {
  onClose: () => void;
  onSimulated: (msg: string) => void;
}) {
  const [scenario, setScenario] = useState<SimScenario>('db-connection-failed');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');

  const run = async () => {
    setBusy(true);
    setResult('');
    try {
      // Build CloudWatch Logs payload and invoke ingest via API
      const res = await apiFetch<any>('/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scenario }),
      });
      const msg = `Injected ${res.eventCount} event(s) for "${res.service}" (${res.correlationId}). Incidents will appear in ~5 s.`;
      setResult(msg);
      onSimulated(msg);
    } catch (err: any) {
      setResult(`Error: ${err.message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={styles.modal} role="dialog" aria-modal="true" aria-label="Simulate CloudWatch logs">
      <div style={{ ...styles.modalInner, maxWidth: 420 }}>
        <div style={styles.modalHeader}>
          <span style={{ color: '#7dffb2', fontFamily: "'IM Fell English', serif" }}>
            Simulate CloudWatch Logs
          </span>
          <button onClick={onClose} style={styles.closeBtn} aria-label="Close">✕</button>
        </div>
        <p style={{ color: '#888', fontSize: '0.85rem', marginBottom: '1rem', lineHeight: 1.5 }}>
          Builds a realistic CloudWatch Logs subscription payload (base64+gzip) and
          pushes it through the ingest Lambda. A new incident will appear in the
          list within seconds with diagnosis ready in ~10 seconds.
        </p>
        <label style={{ color: '#c9a24b', display: 'block', marginBottom: '0.5rem', fontSize: '0.9rem' }}>
          Scenario
        </label>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: '1rem' }}>
          {SIM_SCENARIOS.map(s => (
            <label key={s.id} style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', cursor: 'pointer', color: scenario === s.id ? '#7dffb2' : '#c9a24b' }}>
              <input
                type="radio"
                name="scenario"
                value={s.id}
                checked={scenario === s.id}
                onChange={() => setScenario(s.id)}
                style={{ accentColor: '#7dffb2' }}
              />
              {s.label}
            </label>
          ))}
        </div>
        <button
          onClick={run}
          disabled={busy}
          style={{ ...styles.btn, opacity: busy ? 0.6 : 1 }}
        >
          {busy ? 'Injecting…' : '⚡ Inject Log Batch'}
        </button>
        {result && (
          <div style={{ marginTop: '1rem', fontSize: '0.85rem', color: result.startsWith('Error') ? '#ff6b6b' : '#7dffb2', lineHeight: 1.5 }}>
            {result}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── App ──────────────────────────────────────────────────────────────────────

type AppState = {
  incidents: Incident[];
  apiStatus: 'connecting' | 'ok' | 'error';
  lastUpdated: string;
  diagnosisText: string;
  selectedIncident: Incident | null;
  detailLoading: boolean;
  diagnosing: string | null;    // incidentId being diagnosed
  showSimulate: boolean;
  simMessage: string;
};

type Action =
  | { type: 'SET_INCIDENTS'; payload: Incident[] }
  | { type: 'SET_STATUS'; payload: AppState['apiStatus'] }
  | { type: 'SET_DIAGNOSIS'; payload: string }
  | { type: 'SELECT_INCIDENT'; payload: Incident | null }
  | { type: 'SET_DETAIL'; payload: Incident }
  | { type: 'SET_DETAIL_LOADING'; payload: boolean }
  | { type: 'SET_DIAGNOSING'; payload: string | null }
  | { type: 'SHOW_SIMULATE'; payload: boolean }
  | { type: 'SET_SIM_MSG'; payload: string };

function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'SET_INCIDENTS':
      return { ...state, incidents: action.payload, lastUpdated: new Date().toLocaleTimeString(), apiStatus: 'ok' };
    case 'SET_STATUS':
      return { ...state, apiStatus: action.payload };
    case 'SET_DIAGNOSIS':
      return { ...state, diagnosisText: action.payload };
    case 'SELECT_INCIDENT':
      return { ...state, selectedIncident: action.payload };
    case 'SET_DETAIL':
      return { ...state, selectedIncident: action.payload, detailLoading: false };
    case 'SET_DETAIL_LOADING':
      return { ...state, detailLoading: action.payload };
    case 'SET_DIAGNOSING':
      return { ...state, diagnosing: action.payload };
    case 'SHOW_SIMULATE':
      return { ...state, showSimulate: action.payload };
    case 'SET_SIM_MSG':
      return { ...state, simMessage: action.payload };
    default:
      return state;
  }
}

const initState: AppState = {
  incidents: [],
  apiStatus: 'connecting',
  lastUpdated: '',
  diagnosisText: "Welcome to the séance. Summon incidents or simulate a log batch to begin.",
  selectedIncident: null,
  detailLoading: false,
  diagnosing: null,
  showSimulate: false,
  simMessage: '',
};

function App() {
  const [state, dispatch] = useReducer(reducer, initState);
  const { incidents, apiStatus, lastUpdated, diagnosisText, selectedIncident, diagnosing, showSimulate } = state;
  const { displayed, currentToken } = useSpelling(diagnosisText, 80);

  const fetchIncidents = useCallback(async () => {
    try {
      const data = await apiFetch<Incident[]>('/incidents');
      dispatch({ type: 'SET_INCIDENTS', payload: Array.isArray(data) ? data : [] });
    } catch {
      dispatch({ type: 'SET_STATUS', payload: 'error' });
    }
  }, []);

  useEffect(() => {
    fetchIncidents();
    const id = setInterval(fetchIncidents, 5000);
    return () => clearInterval(id);
  }, [fetchIncidents]);

  const openIncident = async (inc: Incident) => {
    dispatch({ type: 'SELECT_INCIDENT', payload: inc });
    dispatch({ type: 'SET_DETAIL_LOADING', payload: true });
    try {
      const full = await apiFetch<Incident>(`/incidents/${encodeURIComponent(inc.incidentId)}`);
      dispatch({ type: 'SET_DETAIL', payload: full });
      if (full.diagnosis) {
        dispatch({
          type: 'SET_DIAGNOSIS',
          payload: `${full.diagnosis.title}. ${full.diagnosis.rootCause}. Fix: ${full.diagnosis.suggestedFix}`,
        });
      }
    } catch {
      dispatch({ type: 'SET_DETAIL_LOADING', payload: false });
    }
  };

  const diagnose = async (incidentId: string) => {
    dispatch({ type: 'SET_DIAGNOSING', payload: incidentId });
    dispatch({ type: 'SET_DIAGNOSIS', payload: 'Consulting the spirits…' });
    try {
      const res = await apiFetch<any>(`/incidents/${encodeURIComponent(incidentId)}/diagnose`, { method: 'POST' });
      const d = res.diagnosis ?? res;
      dispatch({ type: 'SET_DIAGNOSIS', payload: `${d.title}. ${d.rootCause}. Fix: ${d.suggestedFix}` });
      await fetchIncidents();
      if (selectedIncident) await openIncident({ ...selectedIncident, status: 'diagnosed' });
    } catch (e: any) {
      dispatch({ type: 'SET_DIAGNOSIS', payload: `Diagnosis failed: ${e.message}` });
    } finally {
      dispatch({ type: 'SET_DIAGNOSING', payload: null });
    }
  };

  const statusLabel = {
    connecting: 'Connecting…',
    ok: 'Connected ✓',
    error: 'Offline',
  }[apiStatus];

  return (
    <div style={styles.page}>
      {/* Skip to main content for keyboard users */}
      <a href="#main" style={styles.skipLink}>Skip to main content</a>

      <main id="main" style={styles.container}>
        {/* ── Title ── */}
        <h1 style={styles.h1}>🔮 Ouija Debugger</h1>

        {/* ── Status bar ── */}
        <div style={styles.statusBar} role="status" aria-live="polite">
          <Stat label="Incidents" value={String(incidents.length)} />
          <Stat label="Last Updated" value={lastUpdated || '—'} />
          <Stat label="API" value={statusLabel} glow={apiStatus === 'ok'} />
        </div>

        {/* ── Controls ── */}
        <div style={styles.controls}>
          <button onClick={fetchIncidents} style={styles.btn} aria-label="Refresh incidents list">
            🕯 Summon Incidents
          </button>
          <button onClick={() => dispatch({ type: 'SHOW_SIMULATE', payload: true })} style={{ ...styles.btn, borderColor: '#7dffb2', color: '#7dffb2' }} aria-label="Simulate CloudWatch log batch">
            ⚡ Simulate Logs
          </button>
        </div>

        {/* ── Board ── */}
        <div style={styles.boardWrap} aria-hidden="true">
          <OuijaBoard highlighted={currentToken} />
        </div>

        {/* ── Diagnosis ── */}
        <section style={styles.diagPanel} aria-label="Diagnosis">
          <h2 style={styles.h2}>Spirits Speak</h2>
          {/* Animated spelt-out version (visual only) */}
          <div aria-hidden="true" style={styles.diagAnimated}>{displayed}</div>
          {/* Plain text for screen readers / always-visible fallback */}
          <div style={styles.diagPlain}>{diagnosisText}</div>
        </section>

        {/* ── Incident list ── */}
        <section aria-label="Incident list">
          <h2 style={{ ...styles.h2, marginBottom: '1rem' }}>Incidents</h2>
          {incidents.length === 0 ? (
            <div style={styles.emptyCard}>
              {apiStatus === 'connecting'
                ? 'Reaching through the veil…'
                : 'No incidents yet. Simulate a log batch or trigger a real error.'}
            </div>
          ) : (
            <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {incidents.map(inc => (
                <li key={inc.incidentId}>
                  <IncidentCard
                    incident={inc}
                    onClick={() => openIncident(inc)}
                    onDiagnose={diagnose}
                    diagnosing={diagnosing === inc.incidentId}
                  />
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>

      {/* ── Modals ── */}
      {selectedIncident && (
        <IncidentDetail
          incident={selectedIncident}
          onClose={() => dispatch({ type: 'SELECT_INCIDENT', payload: null })}
          onDiagnose={diagnose}
          diagnosing={diagnosing === selectedIncident.incidentId}
        />
      )}
      {showSimulate && (
        <SimulatePanel
          onClose={() => dispatch({ type: 'SHOW_SIMULATE', payload: false })}
          onSimulated={msg => {
            dispatch({ type: 'SHOW_SIMULATE', payload: false });
            dispatch({ type: 'SET_SIM_MSG', payload: msg });
            dispatch({ type: 'SET_DIAGNOSIS', payload: msg });
          }}
        />
      )}
    </div>
  );
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function Stat({ label, value, glow }: { label: string; value: string; glow?: boolean }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <span style={{ fontSize: '0.78rem', color: '#7dffb2', textTransform: 'uppercase', letterSpacing: 1 }}>{label}</span>
      <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: '0.95rem', color: '#c9a24b', animation: glow ? 'flicker 2s infinite' : 'none' }}>
        {value}
      </span>
    </div>
  );
}

function IncidentCard({ incident, onClick, onDiagnose, diagnosing }: {
  incident: Incident;
  onClick: () => void;
  onDiagnose: (id: string) => void;
  diagnosing: boolean;
}) {
  return (
    <div
      style={styles.incidentCard}
      onClick={onClick}
      onKeyDown={e => e.key === 'Enter' && onClick()}
      tabIndex={0}
      role="button"
      aria-label={`Incident from ${incident.service}, status ${incident.status}`}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
        <span style={{ color: '#7dffb2', fontWeight: 'bold' }}>{incident.service}</span>
        <span style={{ ...styles.badge, background: incident.status === 'diagnosed' ? '#1b3a2b' : '#3a2a1b' }}>
          {incident.status.toUpperCase()}
        </span>
      </div>
      <div style={{ fontSize: '0.82rem', color: '#888' }}>
        {incident.eventCount} event{incident.eventCount !== 1 ? 's' : ''} •{' '}
        {new Date(incident.firstSeen).toLocaleString()}
      </div>
      {incident.diagnosis && (
        <div style={{ marginTop: 6, fontSize: '0.82rem', color: '#c9a24b', fontStyle: 'italic' }}>
          "{incident.diagnosis.title}"
        </div>
      )}
      {incident.status === 'new' && (
        <button
          onClick={e => { e.stopPropagation(); onDiagnose(incident.incidentId); }}
          disabled={diagnosing}
          style={{ ...styles.btnSm, marginTop: 8, opacity: diagnosing ? 0.6 : 1 }}
          aria-label={`Diagnose incident from ${incident.service}`}
        >
          {diagnosing ? 'Consulting spirits…' : '🔮 Ask the Spirits'}
        </button>
      )}
    </div>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles: Record<string, React.CSSProperties> = {
  page: {
    background: '#14100c',
    color: '#c9a24b',
    fontFamily: "'IM Fell English', serif",
    minHeight: '100vh',
  },
  container: {
    maxWidth: 820,
    margin: '0 auto',
    padding: '2rem 1.5rem',
  },
  h1: {
    textAlign: 'center',
    fontSize: 'clamp(1.8rem, 5vw, 3rem)',
    color: '#7dffb2',
    textShadow: '0 0 18px rgba(125,255,178,0.35)',
    marginBottom: '1.25rem',
  },
  h2: {
    color: '#7dffb2',
    fontSize: '1.4rem',
    marginBottom: '0.75rem',
  },
  statusBar: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    background: 'rgba(31,26,20,0.75)',
    border: '1px solid #c9a24b',
    borderRadius: 4,
    padding: '0.75rem 1.25rem',
    marginBottom: '1rem',
    flexWrap: 'wrap',
    gap: '0.5rem',
  },
  controls: {
    display: 'flex',
    justifyContent: 'center',
    gap: '0.75rem',
    marginBottom: '1.5rem',
    flexWrap: 'wrap',
  },
  btn: {
    background: '#1f1a14',
    border: '2px solid #c9a24b',
    color: '#c9a24b',
    padding: '0.6rem 1.2rem',
    fontSize: '1rem',
    fontFamily: "'IM Fell English', serif",
    cursor: 'pointer',
    borderRadius: 4,
    transition: 'box-shadow 0.25s, background 0.25s',
  } as React.CSSProperties,
  btnSm: {
    background: 'transparent',
    border: '1px solid #c9a24b',
    color: '#c9a24b',
    padding: '0.3rem 0.7rem',
    fontSize: '0.85rem',
    fontFamily: "'IM Fell English', serif",
    cursor: 'pointer',
    borderRadius: 3,
  },
  boardWrap: {
    width: '100%',
    aspectRatio: '2.4 / 1',
    marginBottom: '1.5rem',
    borderRadius: 10,
    overflow: 'hidden',
  },
  diagPanel: {
    background: 'rgba(31,26,20,0.8)',
    border: '1px solid #c9a24b',
    borderRadius: 4,
    padding: '1.25rem',
    marginBottom: '1.5rem',
    minHeight: 100,
  },
  diagAnimated: {
    fontFamily: "'JetBrains Mono', monospace",
    fontSize: '0.95rem',
    color: '#c9a24b',
    whiteSpace: 'pre-wrap',
    lineHeight: 1.6,
    minHeight: '2.5rem',
  },
  diagPlain: {
    fontFamily: "'JetBrains Mono', monospace",
    fontSize: '0.9rem',
    color: '#c9a24b',
    whiteSpace: 'pre-wrap',
    lineHeight: 1.5,
    marginTop: '0.5rem',
    borderTop: '1px solid rgba(201,162,75,0.2)',
    paddingTop: '0.5rem',
  },
  emptyCard: {
    background: 'rgba(31,26,20,0.5)',
    border: '1px solid #2a241b',
    borderRadius: 4,
    padding: '1.5rem',
    textAlign: 'center',
    color: '#7dffb2',
    fontStyle: 'italic',
  },
  incidentCard: {
    background: 'rgba(31,26,20,0.75)',
    border: '1px solid #2a241b',
    borderRadius: 4,
    padding: '0.9rem 1rem',
    marginBottom: '0.75rem',
    cursor: 'pointer',
    transition: 'border-color 0.2s, box-shadow 0.2s',
    outline: 'none',
  },
  badge: {
    fontFamily: "'JetBrains Mono', monospace",
    fontSize: '0.75rem',
    padding: '2px 7px',
    borderRadius: 2,
    color: '#c9a24b',
  },
  modal: {
    position: 'fixed',
    inset: 0,
    background: 'rgba(0,0,0,0.75)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 100,
    padding: '1rem',
  } as React.CSSProperties,
  modalInner: {
    background: '#1a1510',
    border: '1px solid #c9a24b',
    borderRadius: 6,
    padding: '1.5rem',
    width: '100%',
    maxWidth: 600,
    maxHeight: '90vh',
    overflowY: 'auto',
    fontFamily: "'JetBrains Mono', monospace",
    fontSize: '0.9rem',
  } as React.CSSProperties,
  modalHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: '1rem',
    gap: '0.5rem',
  },
  closeBtn: {
    background: 'transparent',
    border: 'none',
    color: '#c9a24b',
    fontSize: '1.2rem',
    cursor: 'pointer',
    lineHeight: 1,
    padding: '0 0.25rem',
  },
  metaRow: {
    display: 'flex',
    gap: '1rem',
    flexWrap: 'wrap',
    color: '#888',
    fontSize: '0.8rem',
    marginBottom: '1rem',
  },
  diagBox: {
    background: 'rgba(27,58,43,0.6)',
    border: '1px solid rgba(125,255,178,0.3)',
    borderRadius: 4,
    padding: '0.75rem',
    marginBottom: '1rem',
    color: '#7dffb2',
  },
  diagTitle: {
    fontWeight: 'bold',
    marginBottom: '0.5rem',
    fontSize: '1rem',
    color: '#fff',
  },
  diagRow: {
    marginBottom: '0.35rem',
    color: '#c9a24b',
    fontSize: '0.85rem',
  },
  eventList: {
    maxHeight: 240,
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: '0.4rem',
  } as React.CSSProperties,
  eventRow: {
    display: 'flex',
    gap: '0.75rem',
    fontSize: '0.82rem',
    color: '#c9a24b',
    borderBottom: '1px solid rgba(201,162,75,0.08)',
    paddingBottom: '0.3rem',
    alignItems: 'flex-start',
  },
  skipLink: {
    position: 'absolute',
    left: -9999,
    top: 'auto',
    width: 1,
    height: 1,
    overflow: 'hidden',
  } as React.CSSProperties,
  infoBanner: {
    background: 'rgba(31,26,20,0.85)',
    border: '1px solid #c9a24b',
    borderRadius: 4,
    padding: '0.75rem 1rem',
    margin: '1rem 0',
    color: '#c9a24b',
    fontFamily: "'JetBrains Mono', monospace",
    fontSize: '0.9rem',
  } as React.CSSProperties,
};

// ─── Mount ────────────────────────────────────────────────────────────────────

createRoot(document.getElementById('root') ?? document.body).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
