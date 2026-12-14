// utils/paypalOrder.js
// Puro (sin red ni DB): se prueba en tests/paypalOrder.test.js.

/**
 * ¿La orden de PayPal paga lo que debe? Las órdenes de pago único las arma el
 * navegador (SDK), así que el monto no es de fiar: se compara con el precio del
 * servidor ANTES de capturar, para no cobrar un pago que no vamos a aceptar.
 *
 * @param {object} order     Orden v2 de PayPal.
 * @param {{ amount: number, currency: string }} expected
 * @returns {null | string}  null = correcta; si no, el motivo.
 */
export function orderAmountProblem(order, expected) {
  const price = Number(expected?.amount);
  if (!Number.isFinite(price) || price <= 0) return "El plan no tiene un precio válido para pagar en línea";
  const units = order?.purchase_units || [];
  if (units.length !== 1) return "La orden no tiene el formato esperado";

  // Una orden ya capturada puede venir sin `amount`: se usa el del cobro.
  const money = units[0].amount || units[0].payments?.captures?.[0]?.amount;
  const paid = Number(money?.value);
  const currency = String(money?.currency_code || "").toUpperCase();
  const expectedCurrency = String(expected.currency || "USD").toUpperCase();

  if (currency !== expectedCurrency) return `La moneda (${currency || "?"}) no es la del plan (${expectedCurrency})`;
  if (!Number.isFinite(paid) || Math.round(paid * 100) < Math.round(price * 100)) {
    return `El monto (${money?.value ?? "?"}) no cubre el precio (${price})`;
  }
  return null;
}
