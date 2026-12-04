import pg from "pg";
import { localDevSubject } from "../apps/runtime/src/accounts/local-dev-oidc.mjs";

/** Repair only the reserved, preconfigured local fixture, using its verified local IdP record. */
export async function repairLocalAdcIdentityFixture(config) {
  if (config.runtimeOrigin !== "http://127.0.0.1:18866"
    || config.adcOrigin !== "http://127.0.0.1:18987"
    || config.issuer !== "http://127.0.0.1:18080") {
    throw new Error("Identity fixture repair requires the isolated local preview.");
  }
  for (const [key, prefix] of [["zioon", "zioon_adc_preview_"], ["adc", "adc_zioon_preview_"]]) {
    const url = new URL(config.databases[key]);
    if (url.hostname !== "127.0.0.1" || url.port !== "55432"
      || !url.pathname.startsWith(`/${prefix}`)) throw new Error("Local preview database required.");
  }
  const authority = new pg.Pool({ connectionString: config.databases.zioon, max: 1 });
  const adc = new pg.Pool({ connectionString: config.databases.adc, max: 1 });
  const email = "test@zioon.local";
  try {
    const verified = await authority.query(
      "SELECT subject FROM local_identity_users WHERE email=$1 AND verified=true", [email]);
    if (verified.rows.length !== 1 || verified.rows[0].subject !== localDevSubject(email))
      return { checked: true, correctedFixtureAccounts: 0 };
    const corrected = await adc.query(
      'UPDATE adc_auth_users SET "emailVerified"=true WHERE email=$1 AND "emailVerified"=false RETURNING id',
      [email]);
    return { checked: true, correctedFixtureAccounts: corrected.rowCount };
  } finally {
    await authority.end();
    await adc.end();
  }
}
