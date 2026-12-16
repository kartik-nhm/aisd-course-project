/**
 * Module 1: Telehealth & Live Signaling
 * File: stompBroker.js
 *
 * Production-ready STOMP 1.2 Broker over WebSockets.
 * Handles:
 * - Patient call initiation and ringing notifications to doctor queue
 * - Call accept / reject / cancel lifecycle signaling
 * - Doctor availability signaling
 * - Topic-based pub/sub for Regional Pharmacy Alerts (/topic/pharmacy/alerts/{pincode})
 */

let WebSocketServer = null;
let jwt = null;
const crypto = require('crypto');
const { createConsultationRoom } = require('./callSessionManager');

try {
  WebSocketServer = require('ws').WebSocketServer;
} catch (_e) {
  // Graceful fallback for test runners
}

try {
  jwt = require('jsonwebtoken');
} catch (_e) {
  // Graceful fallback for test runners
}

let messageCounter = 0;

const STOMP_DESTINATIONS = {
  APP_CALL_CREATE: '/app/consultation/create',
  APP_CALL_CREATE_LEGACY: '/app/videocall/create',
  APP_CALL_ACCEPT: '/app/consultation/accept',
  APP_CALL_REJECT: '/app/consultation/reject',
  APP_CALL_CANCEL: '/app/consultation/cancel',
  QUEUE_DOCTOR_CALL_DETAILS: '/user/queue/consultation/call-details',
  QUEUE_DOCTOR_CALL_DETAILS_LEGACY: '/user/queue/videocall-details',
  QUEUE_CALL_RESPONSE: '/user/queue/consultation/call-response',
  TOPIC_DOCTOR_AVAILABILITY: '/topic/doctors/availability',
  QUEUE_VACP_RPC: '/user/queue/vacp/rpc',
  QUEUE_VACP_RPC_RESPONSE: '/user/queue/vacp/rpc-response',
  APP_VACP_RPC: '/app/vacp/rpc',
  APP_VACP_RPC_RESPONSE: '/app/vacp/rpc-response',
};

function normalizePrincipalRole(rawRole) {
  const r = String(rawRole || '').toLowerCase().trim();
  if (r === '01' || r === 'patient') return 'patient';
  if (r === '02' || r === 'doctor') return 'doctor';
  if (r === '03' || r === 'pharmacist') return 'pharmacist';
  if (r === '04' || r === 'admin') return 'admin';
  return r || 'unknown';
}

function parseStompFrame(rawText) {
  const normalized = rawText.replace(/\r/g, '');
  const sep = normalized.indexOf('\n\n');
  const head = sep >= 0 ? normalized.slice(0, sep) : normalized;
  const body = (sep >= 0 ? normalized.slice(sep + 2) : '').replace(/\u0000+$/, '');

  const lines = head.split('\n').filter((l) => l.length > 0);
  const command = lines.shift() || '';
  const headers = {};

  for (const line of lines) {
    const idx = line.indexOf(':');
    if (idx > 0) {
      headers[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }
  }

  return { command, headers, body };
}

function serializeStompFrame(command, headers = {}, body = '') {
  const headerLines = Object.entries(headers).map(([k, v]) => `${k}:${v}`);
  return `${command}\n${headerLines.join('\n')}\n\n${body}\u0000`;
}

function sendFrame(socket, command, headers = {}, body = '') {
  if (socket.readyState === 1) { // OPEN
    socket.send(serializeStompFrame(command, headers, body));
  }
}

class TelehealthStompBroker {
  constructor({ httpServer, path = '/telehealth-ws', jwtSecret }) {
    this.httpServer = httpServer;
    this.path = path;
    this.jwtSecret = jwtSecret;
    this.clients = new Set();
    this.wss = null;
    this.pendingVacpRpcs = new Map();

    if (httpServer) {
      this.init();
    }
  }

  init() {
    if (!WebSocketServer) {
      console.warn('[StompBroker] "ws" package not installed. WebSocket listener deferred.');
      return;
    }
    this.wss = new WebSocketServer({ server: this.httpServer, path: this.path });

    this.wss.on('connection', (socket) => {
      socket.principal = null;
      socket.subscriptions = new Map(); // id -> { destination, id }
      socket.frameBuffer = '';
      this.clients.add(socket);

      socket.on('message', (data) => {
        const chunk = data.toString('utf8');
        if (chunk === '\n') return; // Heartbeat

        socket.frameBuffer += chunk;
        const frames = socket.frameBuffer.split('\u0000');
        socket.frameBuffer = frames.pop() || '';

        for (const rawFrame of frames) {
          const trimmed = rawFrame.trim();
          if (!trimmed) continue;
          const frame = parseStompFrame(trimmed);
          this.handleFrame(socket, frame);
        }
      });

      socket.on('close', () => this.clients.delete(socket));
      socket.on('error', () => this.clients.delete(socket));
    });

    console.log(`[StompBroker] WebSocket STOMP broker initialized on ${this.path}`);
  }

  handleFrame(socket, frame) {
    const { command, headers, body } = frame;

    // 1. CONNECT / STOMP
    if (command === 'CONNECT' || command === 'STOMP') {
      const token = headers.token || headers.Authorization?.replace('Bearer ', '');
      if (!token) {
        sendFrame(socket, 'ERROR', { message: 'Missing auth token' }, 'Token required');
        socket.close();
        return;
      }

      try {
        let payload;
        const allowDemoToken = process.env.NODE_ENV !== 'production';
        if (allowDemoToken && (token.startsWith('demo-') || token === 'demo-pharmacist-token')) {
          payload = {
            sub: token,
            role: token.includes('pharmacist') ? 'pharmacist' : token.includes('doctor') ? 'doctor' : 'patient',
            email: headers.email || headers.doctorEmail || `${token}@telehealth.local`,
            phone: headers.phone || headers.patientPhone || undefined,
            name: headers.name || '',
          };
        } else if (this.jwtSecret) {
          payload = jwt.verify(token, this.jwtSecret);
        } else {
          payload = jwt.decode(token);
        }

        if (!payload) {
          throw new Error('Empty token payload');
        }

        socket.principal = {
          subject: payload.sub || payload.phone || payload.email,
          role: normalizePrincipalRole(payload.role),
          email: payload.email,
          phone: payload.phone,
          name: payload.name || '',
          sessionId: String(headers.sessionId || headers['x-session-id'] || payload.sessionId || '').trim(),
        };

        sendFrame(socket, 'CONNECTED', {
          version: '1.2',
          'heart-beat': '10000,10000',
          server: 'smart-telehealth-stomp',
        });
      } catch (_err) {
        sendFrame(socket, 'ERROR', { message: 'Authentication failed' }, 'Invalid token');
        socket.close();
      }
      return;
    }

    if (!socket.principal) {
      sendFrame(socket, 'ERROR', { message: 'Unauthorized' }, 'Not authenticated');
      socket.close();
      return;
    }

    // 2. SUBSCRIBE
    if (command === 'SUBSCRIBE') {
      const destination = headers.destination;
      const id = headers.id || `sub-${Date.now()}`;
      if (destination) {
        socket.subscriptions.set(id, { id, destination });
      }
      return;
    }

    // 3. UNSUBSCRIBE
    if (command === 'UNSUBSCRIBE') {
      const id = headers.id;
      if (id) socket.subscriptions.delete(id);
      return;
    }

    // 4. SEND
    if (command === 'SEND') {
      const destination = headers.destination;

      if (destination === STOMP_DESTINATIONS.APP_CALL_CREATE || destination === STOMP_DESTINATIONS.APP_CALL_CREATE_LEGACY) {
        this.routeDoctorCallInvite(socket, body);
      } else if (destination === STOMP_DESTINATIONS.APP_CALL_ACCEPT) {
        this.routeCallResponse(socket, body, 'ACCEPTED');
      } else if (destination === STOMP_DESTINATIONS.APP_CALL_REJECT) {
        this.routeCallResponse(socket, body, 'REJECTED');
      } else if (destination === STOMP_DESTINATIONS.APP_CALL_CANCEL) {
        this.routeCallResponse(socket, body, 'CANCELLED');
      } else if (destination === STOMP_DESTINATIONS.APP_VACP_RPC_RESPONSE) {
        this.handleVacpRpcResponse(socket, body);
      } else if (destination === STOMP_DESTINATIONS.APP_VACP_RPC) {
        this.handleVacpRpcRequest(socket, body);
      }
      return;
    }

    // 5. DISCONNECT
    if (command === 'DISCONNECT') {
      socket.close();
    }
  }

  _deliverToQueue(targetMatcher, destinations, messageObj) {
    const messageBody = typeof messageObj === 'string' ? messageObj : JSON.stringify(messageObj);
    let delivered = 0;

    for (const socket of this.clients) {
      if (socket.readyState !== 1 || !socket.principal) continue;
      if (!targetMatcher(socket)) continue;

      for (const sub of socket.subscriptions.values()) {
        if (destinations.includes(sub.destination)) {
          messageCounter += 1;
          sendFrame(
            socket,
            'MESSAGE',
            {
              subscription: sub.id,
              destination: sub.destination,
              'message-id': `call-msg-${messageCounter}`,
              'content-type': 'application/json',
            },
            messageBody
          );
          delivered += 1;
        }
      }
    }
    return delivered;
  }

  pushDoctorCallInvite({
    meetingUuid,
    roomId = '',
    roomUrl = '',
    patientPhone = '',
    patientName = '',
    allergies = '',
    scenario = '',
    doctorEmail = '',
  }) {
    const normalizedDoctor = String(doctorEmail || '').toLowerCase().trim();
    const uuid = String(meetingUuid || '').trim();
    if (!normalizedDoctor || !uuid) return 0;

    const payload = {
      meeting_uuid: uuid,
      roomId,
      roomUrl,
      patient_phonenumber: String(patientPhone || '').trim(),
      patientName,
      allergies,
      scenario,
      doctorEmail: normalizedDoctor,
      timestamp: new Date().toISOString(),
    };

    return this._deliverToQueue(
      (socket) =>
        socket.principal.email?.toLowerCase() === normalizedDoctor ||
        socket.principal.subject?.toLowerCase() === normalizedDoctor,
      [STOMP_DESTINATIONS.QUEUE_DOCTOR_CALL_DETAILS, STOMP_DESTINATIONS.QUEUE_DOCTOR_CALL_DETAILS_LEGACY],
      payload
    );
  }

  routeDoctorCallInvite(sourceSocket, body) {
    let payload;
    try {
      payload = JSON.parse(body || '{}');
    } catch (_e) {
      return 0;
    }

    const patientPhone =
      payload.patientPhone || payload.patient_phonenumber || sourceSocket.principal?.phone || sourceSocket.principal?.subject || '';
    const doctorEmail = payload.doctorEmail || '';
    let meetingUuid = payload.meetingUuid || payload.meeting_uuid || '';
    let roomId = payload.roomId || '';
    let roomUrl = payload.roomUrl || '';

    if (!meetingUuid || !roomId || !roomUrl) {
      const generated = createConsultationRoom({
        patientPhone: patientPhone || 'unknown',
        doctorEmail: doctorEmail || 'doctor@telehealth.local',
        jitsiDomain: process.env.NEXT_PUBLIC_JITSI_DOMAIN || 'meet.codequantum.in',
      });
      meetingUuid = meetingUuid || generated.meetingUuid;
      roomId = roomId || generated.roomId;
      roomUrl = roomUrl || generated.roomUrl;
    }

    return this.pushDoctorCallInvite({
      meetingUuid,
      roomId,
      roomUrl,
      patientPhone,
      patientName: payload.patientName || sourceSocket.principal?.name || '',
      allergies: payload.allergies || '',
      scenario: payload.scenario || '',
      doctorEmail,
    });
  }

  routeCallResponse(sourceSocket, body, status) {
    let payload;
    try {
      payload = JSON.parse(body || '{}');
    } catch (_e) {
      return 0;
    }

    const meetingUuid = String(payload.meetingUuid || payload.meeting_uuid || '').trim();
    const doctorEmail = String(payload.doctorEmail || sourceSocket.principal?.email || '').toLowerCase().trim();
    const patientPhone = String(
      payload.patientPhone ||
        payload.patient_phonenumber ||
        (status === 'CANCELLED' ? sourceSocket.principal?.phone || sourceSocket.principal?.subject || '' : '')
    ).trim();

    if (!meetingUuid) return 0;

    const messageObj = {
      meetingUuid,
      roomId: payload.roomId || '',
      roomUrl: payload.roomUrl || '',
      doctorEmail,
      doctorName: payload.doctorName || sourceSocket.principal?.name || '',
      patientPhone,
      reason: payload.reason || '',
      status,
      timestamp: new Date().toISOString(),
    };

    return this._deliverToQueue(
      (socket) => {
        const principalPhone = String(socket.principal.phone || '').trim();
        const principalSub = String(socket.principal.subject || '').trim();
        const principalEmail = String(socket.principal.email || '').toLowerCase().trim();

        const matchesPatient =
          Boolean(patientPhone) &&
          (principalPhone === patientPhone || principalSub === patientPhone || principalEmail === patientPhone.toLowerCase());
        const matchesDoctor =
          Boolean(doctorEmail) &&
          (principalEmail === doctorEmail || principalSub.toLowerCase() === doctorEmail);

        if (status === 'CANCELLED') {
          return matchesDoctor || (socket !== sourceSocket && matchesPatient);
        }
        return matchesPatient || (socket !== sourceSocket && matchesDoctor && !patientPhone);
      },
      [STOMP_DESTINATIONS.QUEUE_CALL_RESPONSE],
      messageObj
    );
  }

  /**
   * Broadcasts a message to any client subscribed to a given destination or topic.
   * Used for Module 5 Pharmacy Alerts: /topic/pharmacy/alerts/{pincode}
   */
  broadcastToTopic(topic, payload) {
    const bodyStr = typeof payload === 'string' ? payload : JSON.stringify(payload);

    for (const socket of this.clients) {
      if (socket.readyState !== 1) continue;

      for (const sub of socket.subscriptions.values()) {
        if (sub.destination === topic) {
          messageCounter += 1;
          sendFrame(
            socket,
            'MESSAGE',
            {
              subscription: sub.id,
              destination: topic,
              'message-id': `topic-msg-${messageCounter}`,
              'content-type': 'application/json',
            },
            bodyStr
          );
        }
      }
    }
  }

  broadcast(topic, payload) {
    return this.broadcastToTopic(topic, payload);
  }

  _matchesVacpTarget(socket, targetUser) {
    if (!socket?.principal || !targetUser) return false;
    const p = socket.principal;
    const pEmail = String(p.email || '').toLowerCase().trim();
    const pSub = String(p.subject || '').toLowerCase().trim();
    const pPhone = String(p.phone || '').toLowerCase().trim();
    const pSession = String(p.sessionId || '').toLowerCase().trim();

    if (typeof targetUser === 'string') {
      const needle = targetUser.toLowerCase().trim();
      if (!needle) return false;
      return pEmail === needle || pSub === needle || pPhone === needle || (Boolean(pSession) && pSession === needle);
    }

    if (typeof targetUser === 'object') {
      if (targetUser.role && p.role !== normalizePrincipalRole(targetUser.role)) {
        return false;
      }
      let checked = false;
      if (targetUser.sessionId) {
        checked = true;
        if (pSession !== String(targetUser.sessionId).toLowerCase().trim()) return false;
      }
      if (targetUser.email) {
        checked = true;
        const targetEmail = String(targetUser.email).toLowerCase().trim();
        if (pEmail !== targetEmail && pSub !== targetEmail) return false;
      }
      if (targetUser.subject) {
        checked = true;
        if (pSub !== String(targetUser.subject).toLowerCase().trim()) return false;
      }
      if (targetUser.phone) {
        checked = true;
        const targetPhone = String(targetUser.phone).toLowerCase().trim();
        if (pPhone !== targetPhone && pSub !== targetPhone) return false;
      }
      return checked;
    }

    return false;
  }

  hasVacpSubscriber(targetUser) {
    for (const socket of this.clients) {
      if (socket.readyState !== 1 || !socket.principal) continue;
      if (!this._matchesVacpTarget(socket, targetUser)) continue;
      for (const sub of socket.subscriptions.values()) {
        if (sub.destination === STOMP_DESTINATIONS.QUEUE_VACP_RPC) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Sends a session-scoped VACP RPC request to an authenticated browser client subscribed
   * to /user/queue/vacp/rpc and awaits the matching correlationId reply on /app/vacp/rpc-response.
   */
  requestVacpRpc({ targetUser, payload = {}, timeoutMs = 4000 } = {}) {
    if (!targetUser) {
      const err = new Error('targetUser is required for VACP RPC');
      err.code = 'INVALID_TARGET_USER';
      return Promise.reject(err);
    }

    const correlationId = String(payload?.correlationId || crypto.randomUUID()).trim();
    const effectiveTimeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 4000;
    const matcher = (socket) => this._matchesVacpTarget(socket, targetUser);

    const envelope = {
      correlationId,
      method: String(payload?.method || ''),
      params: payload?.params !== undefined ? payload.params : {},
      ...(payload?.sessionId ? { sessionId: String(payload.sessionId) } : {}),
      timestamp: new Date().toISOString(),
    };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingVacpRpcs.delete(correlationId);
        const err = new Error(`VACP RPC timed out after ${effectiveTimeout}ms (correlationId: ${correlationId})`);
        err.code = 'VACP_RPC_TIMEOUT';
        reject(err);
      }, effectiveTimeout);

      if (typeof timer.unref === 'function') {
        timer.unref();
      }

      this.pendingVacpRpcs.set(correlationId, { resolve, reject, timer, matcher });

      const delivered = this._deliverToQueue(matcher, [STOMP_DESTINATIONS.QUEUE_VACP_RPC], envelope);
      if (delivered === 0) {
        clearTimeout(timer);
        this.pendingVacpRpcs.delete(correlationId);
        const err = new Error('No active VACP RPC subscriber for target user');
        err.code = 'NO_ACTIVE_SESSION';
        reject(err);
      }
    });
  }

  handleVacpRpcResponse(sourceSocket, body) {
    let payload;
    try {
      payload = JSON.parse(body || '{}');
    } catch (_e) {
      return false;
    }

    const correlationId = String(payload?.correlationId || '').trim();
    if (!correlationId) return false;

    const pending = this.pendingVacpRpcs.get(correlationId);
    if (!pending) return false;

    // Ensure the replying socket matches the intended target principal
    if (!pending.matcher(sourceSocket)) {
      return false;
    }

    clearTimeout(pending.timer);
    this.pendingVacpRpcs.delete(correlationId);
    pending.resolve(payload);
    return true;
  }

  async handleVacpRpcRequest(sourceSocket, body) {
    let payload;
    try {
      payload = JSON.parse(body || '{}');
    } catch (_e) {
      return;
    }

    const correlationId = String(payload?.correlationId || crypto.randomUUID()).trim();
    const isAdmin = sourceSocket.principal?.role === 'admin';
    const ownTarget =
      sourceSocket.principal?.email || sourceSocket.principal?.phone || sourceSocket.principal?.subject;
    const effectiveTarget = isAdmin && payload?.targetUser ? payload.targetUser : ownTarget;

    try {
      const response = await this.requestVacpRpc({
        targetUser: effectiveTarget,
        payload: {
          correlationId,
          method: payload?.method || '',
          params: payload?.params ?? {},
          sessionId: payload?.sessionId,
        },
        timeoutMs: payload?.timeoutMs || 4000,
      });

      this._deliverToQueue(
        (socket) => socket === sourceSocket,
        [STOMP_DESTINATIONS.QUEUE_VACP_RPC_RESPONSE],
        response
      );
    } catch (err) {
      this._deliverToQueue(
        (socket) => socket === sourceSocket,
        [STOMP_DESTINATIONS.QUEUE_VACP_RPC_RESPONSE],
        {
          correlationId,
          ok: false,
          error: {
            code: err.code || 'VACP_RPC_ERROR',
            message: err.message || 'VACP RPC request failed',
          },
        }
      );
    }
  }
}

module.exports = {
  TelehealthStompBroker,
  STOMP_DESTINATIONS,
  parseStompFrame,
  serializeStompFrame,
};
