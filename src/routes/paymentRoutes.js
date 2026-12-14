// routes/paymentRoutes.js
import { Router } from "express";
import paymentController from "../controllers/paymentController.js";
import { verifyToken, requireAdmin, requireSuperAdmin } from "../middleware/authMiddleware.js";
import { organizationResolver } from "../middleware/organizationResolver.js";

const router = Router();

// Webhooks de PayPal y Paddle (públicos — cada provider valida su firma)
router.post("/webhook/:provider", paymentController.handleWebhook);

// Paddle: el backend crea la transacción y devuelve la URL del checkout;
// el portal permite cambiar tarjeta, cancelar y ver facturas (solo el dueño).
router.post("/paddle/checkout", organizationResolver, verifyToken, paymentController.createPaddleCheckout);
router.post("/paddle/portal", organizationResolver, verifyToken, requireAdmin, paymentController.paddlePortal);

// PayPal SDK: el frontend avisa después de que el usuario aprueba
router.post("/paypal/subscription-created", organizationResolver, verifyToken, paymentController.subscriptionCreated);
router.post("/paypal/order-captured", organizationResolver, verifyToken, paymentController.orderCaptured);

// Promo anual/semestral: la orden la crea el servidor (solo el dueño)
router.post("/paypal/renewal-promo/order", organizationResolver, verifyToken, requireAdmin, paymentController.createRenewalPromoOrder);
router.post("/paypal/renewal-promo/capture", organizationResolver, verifyToken, requireAdmin, paymentController.captureRenewalPromoOrder);

// Manual (solo superadmin: confirman o renuevan pagos sin cobrar nada; antes
// bastaba la sesión de cualquier negocio)
router.post("/checkout", verifyToken, requireSuperAdmin, paymentController.createCheckout);
router.post("/manual-confirm", verifyToken, requireSuperAdmin, paymentController.confirmManualPayment);
router.get("/history/:organizationId", verifyToken, requireSuperAdmin, paymentController.getPaymentHistory);

// Superadmin: diagnóstico de configuración PayPal
router.get("/paypal/diagnose", verifyToken, requireSuperAdmin, paymentController.diagnosePaypal);

// Superadmin: renovación manual por subscriptionId (para webhooks perdidos)
router.post("/paypal/renew-by-subscription", verifyToken, requireSuperAdmin, paymentController.renewBySubscription);

// Superadmin: sync activo de suscripciones PayPal (safety net para webhooks perdidos)
router.post("/paypal/sync-subscriptions", verifyToken, requireSuperAdmin, paymentController.syncPaypalSubscriptions);

export default router;
