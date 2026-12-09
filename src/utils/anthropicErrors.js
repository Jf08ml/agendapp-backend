// utils/anthropicErrors.js — puro (sin red ni DB), probado en tests/anthropicErrors.test.js.

// Saldo de la cuenta de Anthropic agotado. La API lo devuelve como un 400
// invalid_request_error genérico ("Your credit balance is too low to access the
// Anthropic API…"), sin un tipo propio: solo el mensaje lo distingue. Pasó el
// 30 nov – 1 dic y el 7 dic de 2026 y todos los asistentes respondieron error
// sin que nadie se enterara.
const CREDIT_EXHAUSTED_PATTERN = /credit balance is too low/i;

export function isCreditExhaustedError(err) {
  if (!err || err.status !== 400) return false;
  const message = err.error?.error?.message || err.message || "";
  return CREDIT_EXHAUSTED_PATTERN.test(message);
}
