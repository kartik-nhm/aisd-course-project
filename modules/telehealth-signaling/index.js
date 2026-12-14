/**
 * Module 1: Telehealth & Live Signaling
 * Entry Point: index.js
 */

const { TelehealthStompBroker, STOMP_DESTINATIONS, parseStompFrame, serializeStompFrame } = require('./stompBroker');
const { createConsultationRoom, DoctorAvailabilityRegistry } = require('./callSessionManager');

module.exports = {
  TelehealthStompBroker,
  STOMP_DESTINATIONS,
  createConsultationRoom,
  DoctorAvailabilityRegistry,
  parseStompFrame,
  serializeStompFrame,
};
