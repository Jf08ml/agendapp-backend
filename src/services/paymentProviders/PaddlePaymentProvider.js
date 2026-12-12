// services/paymentProviders/PaddlePaymentProvider.js
//
// Paddle Billing (merchant of record) para org → AgenditApp.
// Enfoque: el backend crea la transacción (precio + org en custom_data) y el
// cliente paga en la página /pagar de app.agenditapp.com, el único dominio que
// hay que aprobar en Paddle; Paddle.js abre el checkout solo con ?_ptxn=.
// La membresía se activa con el webhook transaction.completed.
//
// Env: PADDLE_API_KEY, PADDLE_WEBHOOK_SECRET, PADDLE_ENV (sandbox|production),
//      PADDLE_CHECKOUT_URL (p. ej. https://app.agenditapp.com/pagar)

import PaymentProvider from "./PaymentProvider.js";
import { parsePaddleEvent, verifyPaddleSignature } from "../../utils/paddle.js";

const PADDLE_BASE = {
  sandbox: "https://sandbox-api.paddle.com",
  production: "https://api.paddle.com",
};

export default class PaddlePaymentProvider extends PaymentProvider {
  constructor() {
    super("paddle");
  }

  // Se leen en cada uso: dotenv puede cargar después de importar este módulo.
  get env() {
    return process.env.PADDLE_ENV === "production" ? "production" : "sandbox";
  }

  get baseUrl() {
    return PADDLE_BASE[this.env];
  }

  get configured() {
    return !!(process.env.PADDLE_API_KEY && process.env.PADDLE_CHECKOUT_URL);
  }

  async _request(method, path, body) {
    const apiKey = process.env.PADDLE_API_KEY;
    if (!apiKey) throw new Error("PADDLE_API_KEY no está configurado");
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const detail = json?.error?.detail || json?.error?.code || res.statusText;
      const err = new Error(`Paddle ${method} ${path} error ${res.status}: ${detail}`);
      err.paddleError = json?.error;
      throw err;
    }
    return json.data;
  }

  /**
   * Crea la transacción de Paddle y devuelve la URL del checkout
   * (PADDLE_CHECKOUT_URL?return=...&_ptxn=txn_...).
   */
  async createCheckout({ organizationId, planId, priceId, paymentMode, returnUrl, customerId }) {
    const checkoutBase = process.env.PADDLE_CHECKOUT_URL;
    if (!checkoutBase) throw new Error("PADDLE_CHECKOUT_URL no está configurado");

    const checkoutUrl = new URL(checkoutBase);
    if (returnUrl) checkoutUrl.searchParams.set("return", returnUrl);

    const txn = await this._request("POST", "/transactions", {
      items: [{ price_id: priceId, quantity: 1 }],
      ...(customerId ? { customer_id: customerId } : {}),
      custom_data: {
        organizationId: String(organizationId),
        planId: String(planId),
        paymentMode,
      },
      checkout: { url: checkoutUrl.toString() },
    });

    if (!txn?.checkout?.url) throw new Error("Paddle no devolvió la URL del checkout");
    return {
      sessionId: `pdl_${txn.id}`,
      transactionId: txn.id,
      checkoutUrl: txn.checkout.url,
      amount: txn.details?.totals?.grand_total,
      currency: txn.currency_code,
      rawResponse: txn,
    };
  }

  /**
   * Enlace al portal de cliente de Paddle (cambiar tarjeta, cancelar, facturas).
   * Caduca a las pocas horas: se pide cada vez que el usuario lo abre.
   */
  async createPortalSession({ customerId, subscriptionId }) {
    const data = await this._request("POST", `/customers/${customerId}/portal-sessions`, {
      subscription_ids: subscriptionId ? [subscriptionId] : [],
    });
    const sub = data?.urls?.subscriptions?.[0];
    return {
      overviewUrl: data?.urls?.general?.overview || null,
      cancelUrl: sub?.cancel_subscription || null,
      updatePaymentMethodUrl: sub?.update_subscription_payment_method || null,
    };
  }

  parseWebhook(headers, body, rawBody) {
    verifyPaddleSignature({
      header: headers["paddle-signature"],
      rawBody,
      secret: process.env.PADDLE_WEBHOOK_SECRET,
    });
    return parsePaddleEvent(body);
  }
}
