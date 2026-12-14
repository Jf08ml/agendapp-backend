// scripts/enableChristmasTheme.js
// Activa la decoración navideña (Organization.seasonalTheme = "christmas") en los
// negocios con membresía pagada vigente (status "active"). Los que la tienen
// apagada explícitamente también se encienden: el campo no distingue "nunca la
// tocó" de "la apagó", así que se listan para revisar antes de aplicar.
//
// Uso:
//   node scripts/enableChristmasTheme.js          # solo muestra qué cambiaría
//   node scripts/enableChristmasTheme.js --apply  # aplica el cambio
import { config } from "dotenv";
config({ path: `.env.${process.env.NODE_ENV || "development"}` });

import dbConnection from "../src/config/db.js";
import Organization from "../src/models/organizationModel.js";
import Membership from "../src/models/membershipModel.js";
import Plan from "../src/models/planModel.js";

const APPLY = process.argv.includes("--apply");

const run = async () => {
  await dbConnection();

  const allActive = await Membership.find({ status: "active" })
    .select("organizationId planId currentPeriodEnd")
    .populate({ path: "planId", model: Plan, select: "slug displayName name price" })
    .lean();
  // Solo planes pagos: fuera planes gratuitos/demo (precio 0) que estén "active"
  const memberships = allActive.filter((m) => Number(m.planId?.price) > 0);
  const skipped = allActive.length - memberships.length;
  if (skipped) console.log(`Excluidas ${skipped} membresía(s) activas en planes de precio 0.`);

  const orgIds = [...new Set(memberships.map((m) => String(m.organizationId)))];
  const orgs = await Organization.find({ _id: { $in: orgIds } })
    .select("name slug seasonalTheme")
    .lean();
  const planByOrg = new Map(
    memberships.map((m) => [String(m.organizationId), m.planId?.displayName || m.planId?.name || m.planId?.slug || "?"])
  );

  const already = orgs.filter((o) => o.seasonalTheme === "christmas");
  const toEnable = orgs.filter((o) => o.seasonalTheme !== "christmas");

  console.log(`Negocios con membresía activa (pagada): ${orgs.length}`);
  console.log(`Ya la tienen encendida: ${already.length}`);
  console.log(`Se encenderían: ${toEnable.length}\n`);
  for (const o of toEnable) {
    console.log(`  • ${o.name} (${o.slug}) — plan ${planByOrg.get(String(o._id))} — actual: ${o.seasonalTheme ?? "(sin valor)"}`);
  }

  if (!APPLY) {
    console.log("\nModo prueba: no se cambió nada. Ejecuta con --apply para aplicar.");
    process.exit(0);
  }

  const res = await Organization.updateMany(
    { _id: { $in: toEnable.map((o) => o._id) } },
    { $set: { seasonalTheme: "christmas" } }
  );
  console.log(`\nActualizados: ${res.modifiedCount}`);
  process.exit(0);
};

run().catch((err) => {
  console.error("Error:", err);
  process.exit(1);
});
